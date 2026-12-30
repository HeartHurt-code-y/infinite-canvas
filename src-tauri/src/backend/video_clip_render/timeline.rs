//! Local timeline rendering. All strings in ASS are escaped data; no user filter expressions.
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipTransition { pub kind: String, pub seconds: f64 }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipOverlay {
    pub id: String, pub kind: String, pub text: String, pub start: f64, pub end: f64,
    pub x: f64, pub y: f64, pub size: f64, pub color: String, pub background: bool, pub bold: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub font: Option<fonts::ClipFontRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub weight: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub highlight: Option<typography::WordHighlight>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub animation: Option<typography::TextAnimation>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipAudio {
    pub id: String, pub target: MediaReferenceTarget, pub name: String, pub source_identity: String,
    pub offset: f64, pub start: f64, pub end: f64, pub volume: f64, pub fade: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role: Option<ClipAudioRole>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub speed: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub muted: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub fade_in: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub fade_out: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipAudioRole { Narration, BackgroundMusic, SoundEffect }

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipVisualMode { BRoll, PictureInPicture }

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClipVisualCorner { TopLeft, TopRight, BottomLeft, BottomRight }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipVisual {
    pub id: String, pub target: MediaReferenceTarget, pub source_identity: String, pub name: String,
    pub offset: f64, pub start: f64, pub end: f64, pub mode: ClipVisualMode,
    pub corner: ClipVisualCorner, pub scale: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipTimelineSettings {
    pub format: String, pub subtitles: String, pub overlays: Vec<ClipOverlay>,
    #[serde(default)] pub muted: bool,
    #[serde(default)] pub instructions: String,
    #[serde(default)] pub audio: Vec<ClipAudio>,
    #[serde(default)] pub visuals: Vec<ClipVisual>,
    #[serde(default)] pub audio_muted: bool,
    #[serde(default)] pub local_only: bool,
}
impl Default for ClipTimelineSettings {
    fn default() -> Self { Self { format: "mp4".into(), subtitles: "soft".into(), overlays: Vec::new(), muted: false, instructions: String::new(), audio: Vec::new(), visuals: Vec::new(), audio_muted: false, local_only: false } }
}
impl ClipTimelineSettings {
    pub(super) fn validate(&self) -> BackendResult<()> {
        if !matches!(self.format.as_str(), "mp4" | "webm") || !matches!(self.subtitles.as_str(), "soft" | "burn" | "hidden") || self.overlays.len() > 200 || self.instructions.chars().count() > 20000 {
            return Err(invalid("剪辑导出格式或字幕设置无效"));
        }
        let mut ids = std::collections::HashSet::new();
        if self.audio.len() > 30 || self.audio.iter().any(|track| track.id.is_empty() || !ids.insert(&track.id)
            || track.target.media_type() != MediaType::Audio || track.source_identity.is_empty()
            || !track.start.is_finite() || !track.end.is_finite() || track.start < 0.0 || track.end - track.start < 0.04
            || !(0.0..300.0).contains(&track.offset) || !(0.0..=2.0).contains(&track.volume)
            || track.speed.is_some_and(|speed| !(0.5..=2.0).contains(&speed))
            || [track.fade_in, track.fade_out].into_iter().flatten().any(|fade| !(0.0..=300.0).contains(&fade))) {
            return Err(invalid("音频轨无效：请检查素材、裁切范围、轨道位置与音量"));
        }
        ids.clear();
        if self.visuals.len() > 30 || self.visuals.iter().any(|track| track.id.is_empty() || !ids.insert(&track.id)
            || track.target.media_type() != MediaType::Video || track.source_identity.is_empty()
            || !track.start.is_finite() || !track.end.is_finite() || track.start < 0.0 || track.end - track.start < 0.04
            || !(0.0..300.0).contains(&track.offset) || !(0.15..=0.75).contains(&track.scale)) {
            return Err(invalid("补充画面轨无效：请检查视频素材、裁切范围、起始时间和画中画大小"));
        }
        ids.clear();
        for item in &self.overlays {
            typography::validate(item)?;
            if item.id.is_empty() || !ids.insert(&item.id) || !matches!(item.kind.as_str(), "text" | "subtitle")
                || item.text.chars().count() > 2000 || !item.start.is_finite() || !item.end.is_finite()
                || item.start < 0.0 || item.end - item.start < 0.04 || item.end > 300.1
                || !item.x.is_finite() || !item.y.is_finite() || !item.size.is_finite()
                || !(0.0..=100.0).contains(&item.x) || !(0.0..=100.0).contains(&item.y) || !(1.0..=20.0).contains(&item.size)
                || item.color.len() != 7 || !item.color.starts_with('#') || !item.color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit) {
                return Err(invalid("文字或字幕轨无效：时间须在0至300秒内，位置为0至100%，字号为画面高度的1至20%"));
            }
        }
        Ok(())
    }
}

pub(super) fn overlap(left: &ClipEdit, right: &ClipEdit) -> f64 {
    left.transition.as_ref().map(|t| t.seconds.min((left.end - left.start) / 2.0).min((right.end - right.start) / 2.0)).unwrap_or(0.0)
}

impl ClipRenderService {
    pub async fn probe_clip_audio(&self, target: MediaReferenceTarget) -> BackendResult<super::super::video_preparation::VideoPreparationProbe> {
        if target.media_type() != MediaType::Audio { return Err(invalid("音频轨需要音频素材")); }
        let source = self.inner.sources.prepare_media(&target).await?;
        let result = async {
            let ffmpeg = self.inner.engine.ensure_ffmpeg().await?;
            let identity = source_signature(&source.path).await?;
            let mut probe = probe_path(&ffmpeg, &source.path).await?;
            if probe.audio_streams.is_empty() || identity != source_signature(&source.path).await? {
                return Err(invalid("音频已变化或没有可读取的音轨"));
            }
            probe.source_identity = identity;
            Ok(probe)
        }.await;
        let released = self.inner.sources.release(&source.preview_id).await;
        let probe = result?;
        released?;
        Ok(probe)
    }

    async fn mix_timeline_audio(&self, settings: &ClipTimelineSettings, ffmpeg: &Path, directory: &Path, elapsed: f64, cancel: &AtomicBool) -> BackendResult<bool> {
        let tracks: Vec<_> = settings.audio.iter().filter(|track| !settings.audio_muted && !track.muted.unwrap_or(false) && track.offset < elapsed && track.volume > 0.0).collect();
        if tracks.is_empty() { return Ok(false); }
        let mut args = vec!["-i".into(), "joined.mp4".into()];
        let mut graph = String::from("[0:a:0]aresample=48000,aformat=channel_layouts=stereo[original];");
        let mut inputs = String::from("[original]");
        for (index, track) in tracks.iter().enumerate() {
            check_cancel(cancel)?;
            let source = self.inner.sources.prepare_media(&track.target).await?;
            let file = format!("soundtrack-{index}");
            let path = directory.join(&file);
            let result: BackendResult<()> = async {
                tokio::fs::copy(&source.path, &path).await?;
                if source_signature(&path.to_string_lossy()).await? != track.source_identity {
                    return Err(invalid(format!("「{}」的音频文件已变化，请重新添加", track.name)));
                }
                let probe = probe_path(ffmpeg, &path.to_string_lossy()).await?;
                if probe.audio_streams.is_empty() || track.end > probe.duration_seconds + 0.05 {
                    return Err(invalid(format!("「{}」的裁切范围超出实际音频时长", track.name)));
                }
                Ok(())
            }.await;
            let released = self.inner.sources.release(&source.preview_id).await;
            result?;
            released?;
            let duration = track.end - track.start;
            let speed = track.speed.unwrap_or(1.0);
            let played = duration / speed;
            args.extend(["-ss".into(), track.start.to_string(), "-i".into(), file]);
            graph.push_str(&format!("[{}:a:0]aresample=48000,aformat=channel_layouts=stereo,atrim=duration={duration},asetpts=PTS-STARTPTS,volume={}", index + 1, track.volume));
            if speed != 1.0 { graph.push_str(&format!(",atempo={speed}")); }
            let default_fade = if track.fade { 0.3_f64.min(played / 2.0) } else { 0.0 };
            let fade_in = track.fade_in.unwrap_or(default_fade).min(played);
            let fade_out = track.fade_out.unwrap_or(default_fade).min(played);
            if fade_in > 0.0 { graph.push_str(&format!(",afade=t=in:d={fade_in}")); }
            if fade_out > 0.0 { graph.push_str(&format!(",afade=t=out:st={}:d={fade_out}", played - fade_out)); }
            graph.push_str(&format!(",adelay={}:all=1[m{index}];", (track.offset * 1000.0).round() as u32));
            inputs.push_str(&format!("[m{index}]"));
        }
        graph.push_str(&format!("{inputs}amix=inputs={}:duration=first:normalize=0,alimiter=limit=0.98:level=0:latency=1[mix]", tracks.len() + 1));
        args.extend(["-filter_complex".into(), graph, "-map".into(), "[mix]".into(), "-t".into(), elapsed.to_string(), "-c:a".into(), "pcm_s16le".into(), "mixed.wav".into()]);
        self.ffmpeg(ffmpeg, directory, args, cancel).await?;
        Ok(true)
    }

    async fn composite_timeline_visuals(
        &self, settings: &ClipTimelineSettings, ffmpeg: &Path, directory: &Path,
        elapsed: f64, size: (u32, u32), cancel: &AtomicBool,
    ) -> BackendResult<&'static str> {
        let tracks: Vec<_> = settings.visuals.iter().filter(|track| elapsed - track.offset >= 0.04).collect();
        if tracks.is_empty() { return Ok("joined.mp4"); }
        let (width, height) = size;
        let even = |value: f64| ((value / 2.0).round() as u32 * 2).max(2);
        let margin = even(f64::from(width.min(height)) * 0.025);
        let mut args = vec!["-filter_complex_threads".into(), "1".into(), "-i".into(), "joined.mp4".into()];
        let mut graph = String::from("[0:v:0]settb=AVTB,setpts=PTS-STARTPTS[base0];");
        for (index, track) in tracks.iter().enumerate() {
            check_cancel(cancel)?;
            let source = self.inner.sources.prepare_media(&track.target).await?;
            let file = format!("visual-source-{index}");
            let path = directory.join(&file);
            let prepared: BackendResult<()> = async {
                tokio::fs::copy(&source.path, &path).await?;
                let local = path.to_string_lossy();
                if source_signature(&local).await? != track.source_identity {
                    return Err(invalid(format!("「{}」的视频文件已变化，请重新添加", track.name)));
                }
                let metadata = probe_path(ffmpeg, &local).await?;
                if metadata.width == 0 || metadata.height == 0 || track.end > metadata.duration_seconds + 0.05 {
                    return Err(invalid(format!("「{}」的裁切范围超出实际视频时长", track.name)));
                }
                Ok(())
            }.await;
            let released = self.inner.sources.release(&source.preview_id).await;
            prepared?;
            released?;
            let duration = (track.end - track.start).min(elapsed - track.offset);
            let until = track.offset + duration;
            let next = index + 1;
            let (framing, x, y) = match track.mode {
                ClipVisualMode::BRoll => (format!("scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}"), 0, 0),
                ClipVisualMode::PictureInPicture => {
                    let w = even(f64::from(width) * track.scale);
                    let h = even(f64::from(height) * track.scale);
                    let x = match track.corner { ClipVisualCorner::TopLeft | ClipVisualCorner::BottomLeft => margin, _ => width - w - margin };
                    let y = match track.corner { ClipVisualCorner::TopLeft | ClipVisualCorner::TopRight => margin, _ => height - h - margin };
                    (format!("scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black"), x, y)
                }
            };
            args.extend(["-ss".into(), track.start.to_string(), "-i".into(), file]);
            graph.push_str(&format!(
                "[{next}:v:0]trim=duration={duration},settb=AVTB,setpts=PTS-STARTPTS+{offset}/TB,{framing},setsar=1[ins{index}];\
                 [base{index}][ins{index}]overlay={x}:{y}:eof_action=pass:repeatlast=0:enable='gte(t,{offset})*lt(t,{until})'[base{next}];",
                offset = track.offset,
            ));
        }
        args.extend(["-filter_complex".into(), graph.trim_end_matches(';').into(), "-map".into(), format!("[base{}]", tracks.len()),
            "-map".into(), "0:a:0".into(), "-t".into(), elapsed.to_string(), "-c:v".into(), "libx264".into(),
            "-preset".into(), "fast".into(), "-crf".into(), "19".into(), "-pix_fmt".into(), "yuv420p".into(),
            "-c:a".into(), "copy".into(), "visuals.mp4".into()]);
        self.ffmpeg(ffmpeg, directory, args, cancel).await?;
        Ok("visuals.mp4")
    }

    pub(super) async fn finish_timeline(&self, id: &str, command: &StartClipRender, clips: Vec<ClipEdit>, ffmpeg: &Path, directory: &Path, cancel: &AtomicBool) -> BackendResult<()> {
        if clips.is_empty() { return Err(invalid("没有可导出的片段")); }
        let (width, height) = dimensions(&command.params);
        let mut elapsed = 0.0;
        let mut captions: Vec<(f64, f64, String)> = Vec::new();
        for (index, clip) in clips.iter().enumerate() {
            if index > 0 { elapsed -= overlap(&clips[index - 1], clip); }
            let end = elapsed + clip.end - clip.start;
            if !clip.caption.trim().is_empty() { captions.push((elapsed, end, clip.caption.clone())); }
            elapsed = end;
        }
        if command.params.duration_seconds > 0 { elapsed = elapsed.min(command.params.duration_seconds as f64); }
        for overlay in &command.settings.overlays {
            if overlay.kind == "subtitle" && !overlay.text.trim().is_empty() && overlay.start < elapsed {
                captions.push((overlay.start, overlay.end.min(elapsed), overlay.text.clone()));
            }
        }
        captions.sort_by(|a,b| a.0.total_cmp(&b.0));
        let srt = captions.iter().filter(|(start,end,_)| start < &elapsed && end - start >= 0.04).enumerate().map(|(index,(start,end,text))| {
            format!("{}\n{} --> {}\n{}\n\n", index + 1, srt_time(*start), srt_time(end.min(elapsed)), text.replace('\r', ""))
        }).collect::<String>();
        tokio::fs::write(directory.join("captions.srt"), &srt).await?;
        if clips.iter().take(clips.len() - 1).all(|clip| clip.transition.is_none()) {
            let list = (0..clips.len()).map(|i| format!("file 'clip-{i}.mp4'\n")).collect::<String>();
            tokio::fs::write(directory.join("concat.txt"), list).await?;
            self.ffmpeg(ffmpeg, directory, vec!["-f".into(), "concat".into(), "-safe".into(), "1".into(), "-i".into(), "concat.txt".into(), "-c".into(), "copy".into(), "joined.mp4".into()], cancel).await?;
        } else {
            let mut args = vec!["-filter_complex_threads".into(), "1".into()];
            for index in 0..clips.len() { args.extend(["-i".into(), format!("clip-{index}.mp4")]); }
            let mut graph = String::new();
            for index in 0..clips.len() {
                graph.push_str(&format!("[{index}:v]settb=AVTB,setpts=PTS-STARTPTS[v{index}];[{index}:a]asetpts=PTS-STARTPTS[a{index}];"));
            }
            let mut video = "v0".to_owned(); let mut audio = "a0".to_owned();
            let mut duration = clips[0].end - clips[0].start;
            for index in 1..clips.len() {
                let seconds = overlap(&clips[index - 1], &clips[index]);
                if seconds > 0.0 {
                    let kind = match clips[index - 1].transition.as_ref().map(|t| t.kind.as_str()) {
                        Some("black") => "fadeblack",
                        Some("white") => "fadewhite",
                        Some("fadein") => "dissolve",
                        Some("fadeout") => "fadegrays",
                        Some("dip") => "fadeblack",
                        _ => "fade",
                    };
                    graph.push_str(&format!("[{video}][v{index}]xfade=transition={kind}:duration={seconds}:offset={}[xv{index}];[{audio}][a{index}]acrossfade=d={seconds}:c1=tri:c2=tri[xa{index}];", duration - seconds));
                } else {
                    graph.push_str(&format!("[{video}][v{index}]concat=n=2:v=1:a=0[xv{index}];[{audio}][a{index}]concat=n=2:v=0:a=1[xa{index}];"));
                }
                video = format!("xv{index}"); audio = format!("xa{index}"); duration += clips[index].end - clips[index].start - seconds;
            }
            args.extend(["-filter_complex".into(), graph.trim_end_matches(';').into(), "-map".into(), format!("[{video}]"), "-map".into(), format!("[{audio}]"), "-t".into(), elapsed.to_string(),
                "-c:v".into(), "libx264".into(), "-preset".into(), "fast".into(), "-crf".into(), "20".into(), "-pix_fmt".into(), "yuv420p".into(), "-c:a".into(), "aac".into(), "joined.mp4".into()]);
            self.ffmpeg(ffmpeg, directory, args, cancel).await?;
        }
        let burn = command.settings.subtitles == "burn";
        let mut ass = ass_header(width, height);
        let mut ass_count = 0;
        for overlay in &command.settings.overlays {
            if (overlay.kind == "text" || burn) && overlay.start < elapsed && !overlay.text.trim().is_empty() {
                let font = if let Some(font) = &overlay.font { Some(fonts::resolve(&self.inner.planner.app, font).await?) } else { None };
                if let Some(font) = &font {
                    tokio::fs::create_dir_all(directory.join("fonts")).await?;
                    tokio::fs::copy(&font.path, directory.join("fonts").join(format!("{}.ttf",font.font.id))).await?;
                }
                ass.push_str(&typography::events(overlay, width, height, elapsed, font.as_ref())); ass_count += 1;
            }
        }
        if burn {
            let mut cursor = 0.0;
            for (index, clip) in clips.iter().enumerate() {
                if index > 0 { cursor -= overlap(&clips[index - 1], clip); }
                if !clip.caption.trim().is_empty() && cursor < elapsed {
                    let overlay = ClipOverlay { id: String::new(), kind: "subtitle".into(), text: clip.caption.clone(), start: cursor, end: cursor + clip.end - clip.start,
                        x: 50.0, y: 88.0, size: 4.5, color: "#ffffff".into(), background: false, bold: false, font: None, weight: None, highlight: None, animation: None };
                    ass.push_str(&typography::events(&overlay, width, height, elapsed, None)); ass_count += 1;
                }
                cursor += clip.end - clip.start;
            }
        }
        tokio::fs::write(directory.join("overlays.ass"), ass).await?;
        let soft = command.settings.subtitles == "soft" && !srt.is_empty();
        let webm = command.settings.format == "webm";
        let filename = if webm { "output.webm" } else { "output.mp4" };
        let mixed = self.mix_timeline_audio(&command.settings, ffmpeg, directory, elapsed, cancel).await?;
        let video = self.composite_timeline_visuals(&command.settings, ffmpeg, directory, elapsed, (width, height), cancel).await?;
        let mut args = vec!["-i".into(), video.into()];
        if soft { args.extend(["-i".into(), "captions.srt".into()]); }
        if mixed { args.extend(["-i".into(), "mixed.wav".into()]); }
        args.extend(["-map".into(), "0:v:0".into(), "-map".into(), if mixed && soft { "2:a:0" } else if mixed { "1:a:0" } else { "0:a:0" }.into()]);
        if ass_count > 0 { args.extend(["-vf".into(), "ass=overlays.ass:fontsdir=fonts".into()]); }
        if webm {
            args.extend(["-c:v".into(), "libvpx-vp9".into(), "-deadline".into(), "realtime".into(), "-cpu-used".into(), "5".into(), "-crf".into(), "32".into(), "-b:v".into(), "0".into(), "-c:a".into(), "libopus".into()]);
        } else if ass_count > 0 {
            args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), "fast".into(), "-crf".into(), "20".into(), "-c:a".into(), "copy".into()]);
        } else { args.extend(["-c".into(), "copy".into()]); }
        if mixed && !webm { args.extend(["-c:a".into(), "aac".into()]); }
        if soft { args.extend(["-map".into(), "1:0".into(), "-c:s".into(), if webm { "webvtt" } else { "mov_text" }.into(), "-metadata:s:s:0".into(), "language=zho".into()]); }
        args.extend(["-t".into(), elapsed.to_string()]);
        if !webm { args.extend(["-movflags".into(), "+faststart".into()]); }
        args.push(filename.into());
        self.ffmpeg(ffmpeg, directory, args, cancel).await?;
        let probe = probe_path(ffmpeg, &directory.join(filename).to_string_lossy()).await?;
        if probe.width != width || probe.height != height || (probe.duration_seconds - elapsed).abs() > 0.5 || probe.audio_streams.is_empty() { return Err(invalid("成片轨道或时长校验失败，未登记异常文件")); }
        check_cancel(cancel)?;
        let output = self.inner.directory.join(format!("{id}.{}", command.settings.format));
        let project = self.inner.directory.join(format!("{id}.timeline.json"));
        let subtitles = self.inner.directory.join(format!("{id}.srt"));
        tokio::fs::write(&project, serde_json::to_vec_pretty(&json!({"version":1,"name":command.name,"params":command.params,"clips":clips,"settings":command.settings}))?).await?;
        tokio::fs::write(&subtitles, srt).await?;
        tokio::fs::rename(directory.join(filename), &output).await?;
        self.update(id, |record| {
            record.job.status = "completed".into(); record.job.progress = 100.0; record.job.clips = clips;
            record.job.output_path = Some(output.to_string_lossy().into_owned()); record.job.project_path = Some(project.to_string_lossy().into_owned());
            record.job.subtitle_path = Some(subtitles.to_string_lossy().into_owned()); record.job.error = None; record.job.duration_seconds = Some(probe.duration_seconds);
        })?;
        Ok(())
    }
}

fn ass_header(width: u32, height: u32) -> String {
    let font = if cfg!(windows) { "Microsoft YaHei" } else if cfg!(target_os="macos") { "PingFang SC" } else { "Noto Sans CJK SC" };
    format!("[Script Info]\nScriptType: v4.00+\nPlayResX: {width}\nPlayResY: {height}\nWrapStyle: 0\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Default,{font},32,&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,1,0,2,30,30,0,1\nStyle: Box,{font},32,&H00FFFFFF,&H00FFFFFF,&H60000000,&H60000000,0,0,0,0,100,100,0,0,3,8,0,2,30,30,0,1\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n")
}
pub(super) fn ass_time(seconds: f64) -> String {
    let ticks = (seconds.max(0.0) * 100.0).round() as u64;
    format!("{}:{:02}:{:02}.{:02}", ticks / 360000, ticks / 6000 % 60, ticks / 100 % 60, ticks % 100)
}
