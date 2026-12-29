use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    error::{BackendError, BackendResult},
    types::{ExplicitMediaInput, GenerationOperation, MediaType, PromptSegment, StartGenerationCommand},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelightDiffusion {
    Hard,
    Soft,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelightAngles {
    pub azimuth: u16,
    pub elevation: i16,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelightSettings {
    pub version: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub angles: Option<RelightAngles>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brightness: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub diffusion: Option<RelightDiffusion>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rim_direction: Option<String>,
    #[serde(default)]
    pub prompt: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrozenRelight {
    pub settings: RelightSettings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reference: Option<ExplicitMediaInput>,
    pub compiled_instruction: String,
}

fn light_direction(direction: &str, rim: bool) -> Option<String> {
    let (height, side) = if let Some(side) = direction.strip_prefix("high-") {
        ("from an elevated angle, ", side)
    } else if let Some(side) = direction.strip_prefix("low-") {
        ("from a low angle, ", side)
    } else {
        ("", direction)
    };
    if rim && !matches!(side, "back" | "back-left" | "back-right") {
        return None;
    }
    let position = match side {
        "front" => "in front of the subject, near the camera",
        "front-right" => "in front of the subject on camera-right",
        "right" => "on the right side of the image",
        "back-right" => "behind the subject on camera-right",
        "back" => "directly behind the subject",
        "back-left" => "behind the subject on camera-left",
        "left" => "on the left side of the image",
        "front-left" => "in front of the subject on camera-left",
        "top" if height.is_empty() => "directly above the subject",
        "bottom" if height.is_empty() => "directly below the subject",
        _ => return None,
    };
    Some(format!("{height}{position}"))
}

pub fn compile(settings: RelightSettings, generation: &mut StartGenerationCommand) -> BackendResult<()> {
    let invalid = || BackendError::validation("打光参数无效，请重置参数后重试。", Value::Null);
    let images = &generation.explicit_media;
    if generation.operation != GenerationOperation::ImageToImage || generation.generation_count != 1
        || !(1..=2).contains(&images.len())
        || images.iter().any(|input| input.role != "reference" || input.target.media_type() != MediaType::Image)
        || generation.prompt.iter().any(|item| !matches!(item, PromptSegment::Text { .. }))
    {
        return Err(BackendError::validation("打光需要一张原图，可再提供一张打光参考图，每次生成一张图片。", Value::Null));
    }
    let reference = images.get(1).cloned();
    if settings.version != 1
        || settings.angles.as_ref().is_some_and(|angles| angles.azimuth >= 360 || !(-90..=90).contains(&angles.elevation))
        || settings.color.as_ref().is_some_and(|color| {
            color.len() != 7 || !color.starts_with('#') || !color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
        })
        || (settings.direction.as_deref().is_some_and(|direction| light_direction(direction, true).is_some())
            && settings.rim_direction.is_some())
    {
        return Err(invalid());
    }
    if settings.direction.is_none() && settings.angles.is_none() && settings.brightness.is_none() && settings.color.is_none()
        && settings.diffusion.is_none() && settings.rim_direction.is_none() && settings.prompt.trim().is_empty() && reference.is_none()
    {
        return Err(BackendError::validation("请先设置打光参数、描述或参考图。", Value::Null));
    }
    let mut instruction = String::from(
        "Relight the first image. Keep its subject, identity, pose, camera, framing, aspect ratio, objects, scene geometry, materials, and existing text. Change the illumination and light-driven color only, including coherent highlights, reflections and cast shadows. Return a single finished image.",
    );
    if reference.is_some() {
        instruction.push_str(" Use the second image only as a lighting reference for direction, contrast, exposure, and color. Keep the first image's content and composition.");
    }
    if !settings.prompt.trim().is_empty() {
        instruction.push_str("\nDesired lighting: ");
        instruction.push_str(settings.prompt.trim());
    }
    if let Some(direction) = &settings.direction {
        let position = light_direction(direction, false).ok_or_else(invalid)?;
        instruction.push_str(&format!("\nPlace the key light {position}. Illuminate the corresponding surfaces and cast shadows away from that source."));
    }
    if let Some(angles) = &settings.angles {
        instruction.push_str(&format!("\nFor the exact light position use azimuth {} degrees (0 camera-front, 90 image-right, 180 behind, 270 image-left) and elevation {} degrees (positive above eye level).", angles.azimuth, angles.elevation));
    }
    if let Some(brightness) = settings.brightness {
        let exposure = match brightness {
            10 => "very dark, low-key exposure with deep shadows and controlled highlights",
            20 | 25 | 30 => "dim exposure with subdued highlights and distinct shadows",
            40 => "slightly dim exposure",
            50 => "balanced mid-level exposure",
            60 => "slightly bright exposure",
            70 | 75 | 80 => "bright exposure with clearly illuminated surfaces",
            90 => "high-key exposure with bright highlights",
            100 => "very bright, high-key exposure with luminous highlights",
            _ => return Err(invalid()),
        };
        instruction.push_str(&format!("\nSet overall lighting brightness to {brightness}%, {exposure}."));
    }
    if let Some(color) = &settings.color {
        instruction.push_str(&format!("\nUse {color} as the light color. Tint light falling on the scene and preserve its material colors."));
    }
    if let Some(diffusion) = &settings.diffusion {
        instruction.push_str(match diffusion {
            RelightDiffusion::Hard => "\nUse hard, directional light with crisp cast-shadow edges and distinct highlights.",
            RelightDiffusion::Soft => "\nUse soft, diffuse light with broad highlights and gradual shadow transitions.",
        });
    }
    if let Some(direction) = &settings.rim_direction {
        let position = light_direction(direction, true).ok_or_else(invalid)?;
        instruction.push_str(&format!("\nAdd a distinct rim light {position} to separate the outline of the subject from the background."));
    }
    let user_prompt = generation.prompt.iter().filter_map(|segment| match segment {
        PromptSegment::Text { text } => Some(text.as_str()),
        _ => None,
    }).collect::<String>();
    if !user_prompt.trim().is_empty() && user_prompt.trim() != settings.prompt.trim() {
        instruction.push_str("\nAdditional lighting direction: ");
        instruction.push_str(user_prompt.trim());
    }
    generation.prompt = vec![PromptSegment::Text { text: instruction.clone() }];
    generation.relight_snapshot = Some(FrozenRelight { settings, reference, compiled_instruction: instruction });
    Ok(())
}
