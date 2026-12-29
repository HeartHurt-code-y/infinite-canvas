//! Local multi-angle intent compiler. LibTV's private comfyai service is not used.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use super::{error::{BackendError, BackendResult}, types::{GenerationOperation, MediaType, PromptSegment, StartGenerationCommand}};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MultiAngleSettings {
    pub version: u32,
    pub rotation: f64,
    pub tilt: f64,
    pub scale: f64,
    #[serde(default)]
    pub is_wide_angle: bool,
    #[serde(default)]
    pub prompt_enabled: bool,
    #[serde(default)]
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenMultiAngle {
    pub settings: MultiAngleSettings,
    pub horizontal_angle: u32,
    pub vertical_angle: i32,
    pub zoom: f64,
    pub instruction_origin: String,
    pub compiled_instruction: String,
}

pub fn compile(settings: MultiAngleSettings, generation: &mut StartGenerationCommand) -> BackendResult<()> {
    if settings.version != 1 || !settings.rotation.is_finite() || !settings.tilt.is_finite() || !settings.scale.is_finite()
        || !(0.0..360.0).contains(&settings.rotation) || !(-90.0..=90.0).contains(&settings.tilt)
        || !(0.0..=100.0).contains(&settings.scale) || settings.prompt.chars().count() > 4000 {
        return Err(BackendError::validation("多角度参数无效，请重置参数后重试。", Value::Null));
    }
    if generation.operation != GenerationOperation::ImageToImage || generation.generation_count != 1
        || !matches!(generation.explicit_media.as_slice(), [image] if image.target.media_type() == MediaType::Image)
        || generation.prompt.iter().any(|item| !matches!(item, PromptSegment::Text { .. })) {
        return Err(BackendError::validation("多角度需要且只能使用一张原图，每次生成一张结果。", Value::Null));
    }
    let horizontal_angle = settings.rotation.round() as u32 % 360;
    // Match the current shipped LibTV submit contract, including its UI/server range difference.
    let vertical_angle = settings.tilt.clamp(-30.0, 60.0).round() as i32;
    let zoom = settings.scale / 10.0;
    let direction = match horizontal_angle {
        0..=22 | 338..=359 => "front view",
        23..=67 => "front-right three-quarter view",
        68..=112 => "right side view",
        113..=157 => "rear-right three-quarter view",
        158..=202 => "back view",
        203..=247 => "rear-left three-quarter view",
        248..=292 => "left side view",
        _ => "front-left three-quarter view",
    };
    let elevation = if vertical_angle < 0 { "low-angle shot, looking up at the subject" }
        else if vertical_angle >= 45 { "high-angle shot, looking down at the subject" }
        else if vertical_angle > 0 { "elevated camera, looking slightly down" } else { "eye-level shot" };
    let framing = if zoom <= 3.0 { "wide shot, full subject and surrounding environment visible" }
        else if zoom <= 6.0 { "medium shot" } else { "close-up shot" };
    let mut instruction = format!("Re-photograph the exact same subject and scene in the reference image from a new camera viewpoint. Orbit the camera horizontally by {horizontal_angle} degrees around the subject (0=front, 90=right side, 180=back, 270=left side): {direction}. Set the camera elevation to {vertical_angle} degrees: {elevation}. Camera distance/zoom is {zoom} on a 0–10 scale: {framing}. Infer the newly visible surfaces while preserving the subject's identity, geometry, materials, colors, markings, lighting and scene style. Produce one coherent photograph with correct 3D perspective. Do not merely rotate or mirror the flat reference image. Do not add labels, angle diagrams, grids, borders or multiple views.");
    if settings.is_wide_angle { instruction.push_str(" Use a wide-angle fisheye lens with visible edge distortion."); }
    if settings.prompt_enabled && !settings.prompt.trim().is_empty() {
        instruction.push_str("\nAdditional direction: "); instruction.push_str(settings.prompt.trim());
    }
    let user_prompt = generation.prompt.iter().filter_map(|segment| match segment {
        PromptSegment::Text { text } => Some(text.as_str()), _ => None,
    }).collect::<String>();
    if !user_prompt.trim().is_empty() && (!settings.prompt_enabled || user_prompt.trim() != settings.prompt.trim()) {
        instruction.push_str("\nUser direction: "); instruction.push_str(user_prompt.trim());
    }
    generation.prompt = vec![PromptSegment::Text { text: instruction.clone() }];
    generation.multi_angle_snapshot = Some(FrozenMultiAngle { settings, horizontal_angle, vertical_angle, zoom,
        instruction_origin: "local-image-edit-v1".into(), compiled_instruction: instruction });
    Ok(())
}
