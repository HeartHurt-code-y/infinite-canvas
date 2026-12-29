import { string } from "valibot";
import { generationClient, type ExplicitMediaInput, type PromptSegment, type StartGenerationCommand } from "../../lib/backend";
import { invokeDesktop } from "../../lib/ipc";
import { modelParameterCapabilities } from "../../lib/modelCapabilities";
import { videoPreparationClient } from "../../lib/videoPreparation";
import { shortDramaRestyleMode, shortDramaRestyleRole } from "./shortDramaModel";
import { prepareRemakeClip, waitForRemakePreparation } from "./shortDramaRemakeModel";
import { buildCreateExplicitMedia, buildSubmitParameters, referenceTargetOf, type CreateModelOption, type CreateReference } from "./useCreateSession";

export const remakeReferenceLabels = { motion: "动作捕捉PRO", white: "白模参考" } as const;
export type RemakeReferenceKind = keyof typeof remakeReferenceLabels;

export const remakeReferenceKey = (shotId: string, kind: RemakeReferenceKind) => `remake-reference:${kind}:${shotId}`;
export const isRemakeReferenceKey = (key: string) => key.startsWith("remake-reference:");
export const isRemakeWhiteKey = (key: string) => key.startsWith("remake-reference:white:");

export function shortDramaVideoPrompt(model: CreateModelOption, text: string, media: readonly ExplicitMediaInput[] = []): PromptSegment[] {
  if (model.adapterId !== "atlascloud_v1" || model.remoteModelId.toLowerCase() !== "kwaivgi/kling-v4.0/reference-to-video") {
    return [{ kind: "text", text }];
  }
  const segments: PromptSegment[] = [];
  let start = 0;
  for (const match of text.matchAll(/@(视频|图片)(\d+)/g)) {
    const kind = match[1] === "视频" ? "video" : "image";
    const input = media.find(item => item.target.mediaType === kind && item.typePosition === Number(match[2]));
    if (!input) continue;
    if (match.index > start) segments.push({ kind: "text", text: text.slice(start, match.index) });
    segments.push({ kind: "media_reference", mentionId: `shot-${match.index}`, target: input.target,
      displayNameSnapshot: input.displayNameSnapshot, typePosition: input.typePosition ?? null, contentIndex: input.contentIndex ?? null });
    start = match.index + match[0].length;
  }
  if (start < text.length) segments.push({ kind: "text", text: text.slice(start) });
  return segments;
}

export async function startRemakeReference(kind: RemakeReferenceKind, source: CreateReference, canvasId: string,
  requestId: string, name: string, depthProviderId: string | undefined, model: CreateModelOption | undefined) {
  const base = {
    clientTaskId: requestId, sourceNodeId: requestId, canvasId, operation: "video_generation",
    outputName: name, generationCount: 1,
  } as const;
  if (kind === "motion") {
    if (!depthProviderId) throw new Error("请在供应商设置中配置并启用火山 AI MediaKit，再生成动作捕捉视频。");
    const generation: StartGenerationCommand = {
      ...base, providerConnectionId: depthProviderId, modelDefinitionId: "", prompt: [],
      explicitMedia: buildCreateExplicitMedia([{ ...source, role: "reference_video" }]),
    };
    return invokeDesktop("start_short_drama_video_depth", string(), { generation });
  }

  const mode = model && shortDramaRestyleMode(model, false);
  if (!model || !mode) throw new Error("请选择支持原片视频输入的成片模型生成白模，或导入已有的白模视频。");
  const capabilities = modelParameterCapabilities(model.operationSchema, "video_generation", model.remoteModelId);
  const parameters = buildSubmitParameters(capabilities, capabilities.some(item => item.key === "generate_audio")
    ? { generate_audio: false } : {}, true);
  const explicitMedia = buildCreateExplicitMedia([{ ...source, role: shortDramaRestyleRole(model, mode) }]);
  return generationClient.start({
    ...base, providerConnectionId: model.providerConnectionId, modelDefinitionId: model.modelDefinitionId,
    videoTaskType: mode, parameters, explicitMedia,
    prompt: shortDramaVideoPrompt(model, [
      "将 @视频1 中的画面重建成无贴图的三维白模参考视频。主体、人物、道具和背景只保留传达空间与动作的几何体，材质统一为不反光的浅灰白。",
      "逐镜保持原摄影机视角、景别、切镜时间、物体尺寸、前后景关系、站位、遮挡和运动轨迹。保持画面边界与节奏，不添加镜头或主体。",
      "去掉原始材质、颜色、图案、字幕和装饰灯光。以统一中性的柔光表现几何体和接触阴影，使人物朝向、空间关系和轮廓一直清晰。输出白模本身。",
    ].join("\n"), explicitMedia),
  });
}

export async function remakeReferencePreview(reference: CreateReference) {
  const probe = await videoPreparationClient.probe(referenceTargetOf(reference));
  // MediaKit returns HEVC. Keep its original bytes for the generation input and use H.264 for desktop playback.
  return (await prepareRemakeClip({ id: "reference-preview", reference, probe },
    { label: "播放预览", start: 0, end: probe.durationSeconds }, true)).path;
}

export async function finishWhiteModelReference(reference: CreateReference) {
  const source = referenceTargetOf(reference);
  const probe = await videoPreparationClient.probe(source);
  const job = await videoPreparationClient.start({
    source, sourceIdentity: probe.sourceIdentity,
    operation: "white_model_reference", name: reference.name, startSeconds: 0, endSeconds: probe.durationSeconds,
  });
  return (await waitForRemakePreparation(job)).path;
}
