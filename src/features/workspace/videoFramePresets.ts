import firstFrameUrl from "../../assets/video-frame-presets/first-frame.png";
import lastFrameUrl from "../../assets/video-frame-presets/last-frame.png";
import { importCanvasMediaCaptures } from "./directorMedia";

export type VideoFramePreset = "first_frame" | "first_last_frame";

const firstFrame = { name: "首帧", url: firstFrameUrl };
const lastFrame = { name: "尾帧", url: lastFrameUrl };

export const VIDEO_FRAME_PRESETS = {
  first_frame: {
    label: "首帧生成视频",
    prompt: "从当前图片开始，生成一段动作自然流畅的视频。",
    frames: [firstFrame],
  },
  first_last_frame: {
    label: "首尾帧生成视频",
    prompt: "特写一只手从白色帆布包里拿出青柠气泡水，镜头自然过渡到草地上的短发女生仰头喝下同一罐饮料。自然光明亮柔和，暖色胶片质感，保持饮料罐外观一致。",
    frames: [firstFrame, lastFrame],
  },
} as const;

export async function importVideoFramePreset(mode: VideoFramePreset, signal: AbortSignal) {
  const frames = await Promise.all(VIDEO_FRAME_PRESETS[mode].frames.map(async ({ name, url }) => {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`无法读取${name}示例图片。`);
    return { name, blob: await response.blob(), kind: "image" as const, aspectRatio: 480 / 358 };
  }));
  return importCanvasMediaCaptures(frames, signal);
}
