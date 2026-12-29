use super::*;

const PADDING: f64 = 0.12;
const MIN_CLIP: f64 = 0.08;

impl ClipRenderService {
    /// Analyzes the existing timeline without creating a job or changing its settings.
    pub async fn detect_clip_pauses(&self, clips: Vec<ClipEdit>) -> BackendResult<Vec<ClipEdit>> {
        validate_clips(&clips, false)?;
        if clips.iter().map(|clip| clip.end - clip.start).sum::<f64>() > 300.1 {
            return Err(invalid("素材粗剪最多分析 300 秒，请先裁短素材"));
        }
        let ffmpeg = self.inner.engine.ensure_ffmpeg().await?;
        let mut result = Vec::new();
        for clip in clips {
            let source = self.inner.sources.prepare_media(&clip.target).await?;
            let analysis = async {
                let identity = source_signature(&source.path).await?;
                if clip.source_identity.as_ref().is_some_and(|saved| saved != &identity) {
                    return Err(invalid(format!("「{}」的源文件已变化，请重新添加", clip.name)));
                }
                let probe = probe_path(&ffmpeg, &source.path).await?;
                if clip.end > probe.duration_seconds + 0.05 {
                    return Err(invalid(format!("「{}」的裁切范围超出实际视频时长", clip.name)));
                }
                let ranges = if probe.audio_streams.is_empty() {
                    Vec::new()
                } else {
                    let duration = clip.end - clip.start;
                    let mut command = tokio::process::Command::new(&ffmpeg);
                    command.args(["-nostdin", "-hide_banner", "-loglevel", "info", "-ss"])
                        .arg(clip.start.to_string()).arg("-t").arg(duration.to_string())
                        .arg("-i").arg(&source.path)
                        .args(["-map", "0:a:0", "-vn", "-af", "silencedetect=noise=-38dB:d=0.45", "-f", "null", "-"])
                        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
                    #[cfg(windows)] command.creation_flags(0x0800_0000);
                    let output = tokio::time::timeout(Duration::from_secs(90), command.output())
                        .await.map_err(|_| invalid("素材粗剪分析超时，请裁短素材后重试"))??;
                    if !output.status.success() {
                        return Err(invalid(format!("无法分析「{}」的原声音轨", clip.name)));
                    }
                    pause_ranges(&String::from_utf8_lossy(&output.stderr), duration)
                };
                if identity != source_signature(&source.path).await? {
                    return Err(invalid("素材在分析过程中发生变化，请重新添加"));
                }
                Ok((identity, ranges))
            }.await;
            let release = self.inner.sources.release(&source.preview_id).await;
            let (identity, ranges) = analysis?;
            release?;
            let before = result.len();
            let mut cursor = clip.start;
            for (start, end) in ranges {
                let cut_start = clip.start + start;
                let cut_end = clip.start + end;
                if cut_start - cursor >= MIN_CLIP {
                    result.push(ClipEdit { start: cursor, end: cut_start, transition: None,
                        source_identity: Some(identity.clone()), ..clip.clone() });
                }
                cursor = cut_end;
            }
            if clip.end - cursor >= MIN_CLIP || result.len() == before {
                result.push(ClipEdit { start: if result.len() == before && clip.end - cursor < MIN_CLIP { clip.start } else { cursor },
                    source_identity: Some(identity), ..clip });
            } else if let Some(last) = result.last_mut() {
                last.transition = clip.transition;
            }
            if result.len() > 60 {
                return Err(invalid("粗剪后超过 60 个片段，请分批处理素材"));
            }
        }
        Ok(result)
    }
}

fn pause_ranges(diagnostic: &str, duration: f64) -> Vec<(f64, f64)> {
    let mut start = None;
    let mut ranges = Vec::new();
    for line in diagnostic.lines().filter(|line| line.starts_with("[Parsed_silencedetect_")) {
        let value = |marker| line.split_once(marker)?.1.split_whitespace().next()?.parse::<f64>().ok()
            .filter(|time| time.is_finite()).map(|time| time.clamp(0.0, duration));
        if let Some(time) = value("silence_start:") { start = Some(time); }
        if let Some(end) = value("silence_end:") && let Some(begin) = start.take() {
            // An entirely silent source is not evidence that the picture is disposable.
            if begin <= 0.04 && end >= duration - 0.04 { continue; }
            let left = if begin <= 0.04 { 0.0 } else { begin + PADDING };
            let right = if end >= duration - 0.04 { duration } else { end - PADDING };
            if right - left >= MIN_CLIP { ranges.push((left, right)); }
        }
    }
    ranges
}
