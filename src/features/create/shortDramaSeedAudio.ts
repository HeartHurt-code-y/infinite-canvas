import { generationClient, type PromptSegment } from "../../lib/backend";
import { clipRenderClient } from "../../lib/videoClipEditing";
import { soundtrackSampleRates, type DramaSoundtrack, type SoundtrackSampleRate } from "./shortDramaSoundtrack";
import type { SoundtrackAnalysis } from "./shortDramaSoundtrackAnalysis";
import { referenceTargetOf, waitForSavedCreateAudio, type CreateModelOption, type CreateReference } from "./useCreateSession";

export type ScoreModel = "seedAudio" | "standard";

export async function generateSeedAudioScore({ model, canvasId, episode, description, sampleRate, references, analysis }: {
  model: CreateModelOption; canvasId: string; episode: number; description: string; sampleRate: SoundtrackSampleRate;
  references: readonly CreateReference[]; analysis: SoundtrackAnalysis;
}): Promise<DramaSoundtrack> {
  if (!soundtrackSampleRates.includes(sampleRate)) throw new Error("请选择有效的采样率。");
  const taskId = crypto.randomUUID();
  const cues = analysis.cuts.slice(0, 24).map(time => `${time.toFixed(2)} 秒`).join("、");
  const text = `${description}\n目标时长 ${analysis.duration.toFixed(2)} 秒。${cues ? `画面切点在 ${cues}。` : ""}`;
  const prompt: PromptSegment[] = [{ kind: "text", text }];
  for (const [index, reference] of references.entries()) {
    if (reference.mediaType !== "audio" && reference.mediaType !== "image") continue;
    prompt.push({ kind: "media_reference", mentionId: `score-${index}`, target: referenceTargetOf(reference), displayNameSnapshot: reference.name });
  }
  const outputName = `第 ${episode} 集配乐`;
  const id = await generationClient.start({ clientTaskId: taskId, canvasId, sourceNodeId: `soundtrack-${episode}`,
    operation: "speech_generation", providerConnectionId: model.providerConnectionId, modelDefinitionId: model.modelDefinitionId,
    generationCount: 1, outputName, prompt, explicitMedia: [], parameters: { audio_tool: "speech", format: "wav", sample_rate: sampleRate },
  }).catch(async (error: unknown) => {
    if (await generationClient.getProgress(taskId).catch(() => null)) return taskId;
    throw error;
  });
  const path = await waitForSavedCreateAudio(id, 10 * 60_000, "SeedAudio 仍在处理，请从生成历史查看结果。");
  const audio = await clipRenderClient.probeAudio({ kind: "local_file", path, mediaType: "audio" });
  return { model: "seedAudio", path, name: outputName, seconds: audio.durationSeconds, sampleRate };
}
