import * as v from "valibot";
import {
  generationClient, type GenerationOperation, type PromptSegment, type StartGenerationCommand,
} from "../../lib/backend";
import { invokeDesktop } from "../../lib/ipc";
import type { ModelParameterValue } from "../../lib/modelCapabilities";
import { ATLASCLOUD_ADAPTER_ID, DOUBAO_TTS_REQUEST_PROFILE, GATEWAY_TTS_REQUEST_PROFILE,
  generationAudioTool, speechRequestProfile, type GenerationAudioTool } from "../../lib/providerAdapters";
import { ATLAS_SEED_AUDIO_PROFILE, ELEVEN_MUSIC_PROFILE, ELEVEN_SPEECH_PROFILE, MUREKA_SONG_PROFILE,
  musicModelSupportsInput } from "../workspace/audioStudio";
import type { AgentCreationModeId } from "./createAgentModel";
import { buildCreateExplicitMedia, referenceTargetOf, waitForSavedCreateAudio, type CreateModelOption, type CreateRecord, type CreateReference } from "./useCreateSession";

export type SpecialMode = "music" | "audio" | "digitalHuman" | "actionCopy";
type TaskTool = "create_seed_audio" | "create_mini_max_music" | "digital_human" | "digital_human_basic" |
  "action_copy" | "action_copy_master" | "action_copy_fast";
type SpecialParameters = Readonly<Record<string, ModelParameterValue | readonly string[]>>;

export interface CreationVoice {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly gender?: string;
  readonly age?: string;
  readonly language?: string;
  readonly providerId?: string;
  readonly reference?: CreateReference;
}

export const CREATION_VOICES: readonly CreationVoice[] = [
  ["沉稳男声", "男", "成年", "低沉、克制、口齿清楚"],
  ["随性女声", "女", "青年", "自然、轻松、略带气声"],
  ["元气少女", "女", "青年", "明亮、活泼、语调有起伏"],
  ["阳光男生", "男", "青年", "清朗、有活力、亲切"],
  ["温柔淑女", "女", "成年", "柔和、清晰、平静"],
  ["耿直女声", "女", "成年", "清晰、直爽、说话利落"],
  ["儒雅大叔", "男", "成年", "稳重温厚、语速舒缓"],
  ["沉稳老者", "男", "老年", "低缓、温和，带成熟的颗粒感"],
].map(([name, gender, age, description]) => ({
  id: name!, name: name!, gender: gender!, age: age!, language: "普通话", description: description!,
}));

export const MUSIC_STYLES = [
  ["曲风", ["流行摇滚", "流行舞曲", "独立民谣", "后摇", "爵士嘻哈", "新灵魂乐", "巴萨诺瓦", "合成器浪潮", "氛围电子", "极简古典"]],
  ["情绪", ["克制浪漫", "微醺松弛", "甜中带涩", "温柔惆怅", "冷感疏离", "暗涌不安", "迷幻恍惚", "释然平静", "坚定昂扬", "荒诞俏皮"]],
  ["乐器", ["毛毡钢琴", "罗德电钢琴", "尼龙弦吉他", "滑棒吉他", "无品贝斯", "弱音小号", "手碟", "颤音琴", "拨奏弦乐", "模拟合成器"]],
  ["人声风格", ["贴耳气声", "慵懒", "沙哑烟嗓", "清冷", "温暖", "轻盈假声", "灵魂乐转音", "层叠和声", "声码器人声", "梦幻混响人声"]],
  ["音乐质感", ["颗粒延迟", "磁带饱和", "低保真颗粒", "复古失真", "宽阔声场", "长尾混响", "黑胶底噪", "低频包裹", "空气感高频", "极简留白"]],
] as const;

export type SpecialAudioMode = "dubbing" | "reading" | "soundEffect" | "voiceDesign";

export interface SpecialDraft {
  readonly model: string;
  readonly speechModel?: string;
  readonly prompt: string;
  readonly secondary: string;
  readonly audioMode: SpecialAudioMode;
  readonly role: CreateReference | null;
  readonly drive: CreateReference | null;
  readonly references: readonly CreateReference[];
  readonly voice: CreationVoice | null;
  readonly instrumental: boolean;
  readonly gender: string;
  readonly styles: readonly string[];
  readonly duration: number | null;
}

export const EMPTY_SPECIAL_DRAFT: SpecialDraft = {
  model: "", prompt: "", secondary: "", audioMode: "dubbing",
  role: null, drive: null, references: [], voice: null,
  instrumental: false, gender: "", styles: [], duration: null,
};

const SPECIAL_LABELS: Record<SpecialMode, string> = {
  music: "音乐生成", audio: "音频生成", digitalHuman: "数字人", actionCopy: "动作模仿",
};
const SOURCE_PREFIX = "create-mode/";
const SPEECH_SOURCE = "create-mode/digitalHuman/speech";
const MUSIC_3 = "minimax/music-3.0";
const SEED_AUDIO = "bytedance/seed-audio-1.0";

export function isSpecialMode(mode: AgentCreationModeId): mode is SpecialMode {
  return mode === "music" || mode === "audio" || mode === "digitalHuman" || mode === "actionCopy";
}

export function specialModeFromRecord(record: CreateRecord): SpecialMode | undefined {
  const mode = record.sourceNodeId.slice(SOURCE_PREFIX.length) as SpecialMode;
  if (record.sourceNodeId.startsWith(SOURCE_PREFIX) && isSpecialMode(mode)) return mode;
  if (record.operation === "speech_generation") return record.parameters["audio_tool"] === "music" ? "music" : "audio";
  return undefined;
}

export function isCreationSpeechStep(source: string) {
  return source === SPEECH_SOURCE;
}

export interface SpecialModel {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
  readonly providerId: string | null;
  readonly modelDefinitionId?: string;
  readonly tool?: TaskTool;
  readonly preset?: string;
  readonly audioTool?: GenerationAudioTool;
  readonly speechProfile?: string;
  readonly parameters?: SpecialParameters;
  readonly durationControl?: boolean;
  readonly lyricsOnly?: boolean;
}

const DIGITAL_MODELS = [
  { value: "master", label: "大师模式", remote: "bytedance/avatar-omni-human-v1.5", tool: "digital_human", parameters: { output_resolution: 1080 } },
  { value: "fast", label: "快速模式", remote: "bytedance/avatar-omni-human-v1.5", tool: "digital_human", parameters: { output_resolution: 720 } },
  { value: "basic", label: "基础模式", remote: "kwaivgi/kling-v2.6-std/avatar", tool: "digital_human_basic" },
] as const;
const ACTION_MODELS = [
  { value: "master", label: "大师", remote: "kwaivgi/kling-v3.0-pro/motion-control", tool: "action_copy_master" },
  { value: "lively", label: "生动", remote: "alibaba/wan-2.2/animate-move", tool: "action_copy" },
  { value: "fast", label: "快速", remote: "kwaivgi/kling-v2.6-std/motion-control", tool: "action_copy_fast" },
] as const;

export function supportsReferenceAudio(model: SpecialModel): boolean {
  return model.speechProfile === ATLAS_SEED_AUDIO_PROFILE || model.speechProfile === GATEWAY_TTS_REQUEST_PROFILE;
}

export function specialModels(mode: SpecialMode, models: readonly CreateModelOption[], atlas: string | null,
  audioMode: SpecialDraft["audioMode"]): readonly SpecialModel[] {
  if (mode === "digitalHuman" || mode === "actionCopy") {
    return (mode === "digitalHuman" ? DIGITAL_MODELS : ACTION_MODELS).flatMap(({ remote, ...preset }): SpecialModel[] => {
      const bindings = models.filter(item => item.remoteModelId === remote && item.adapterId === ATLASCLOUD_ADAPTER_ID
        && item.operations.includes("video_generation"));
      return bindings.length ? bindings.map(item => ({ ...preset, preset: preset.value,
        value: `${preset.value}:${item.modelDefinitionId}`, description: `${item.displayName} · ${item.providerName}`,
        providerId: item.providerConnectionId, modelDefinitionId: item.modelDefinitionId,
      })) : [{ ...preset, preset: preset.value, providerId: atlas }];
    });
  }
  const audioTool = mode === "music" ? "music" : audioMode === "reading" || audioMode === "dubbing" ? "speech" : audioMode;
  const choices = models.flatMap((item): SpecialModel[] => {
    if (!item.operations.includes("speech_generation") || generationAudioTool(item.operationSchema) !== audioTool) return [];
    const profile = speechRequestProfile(item.operationSchema);
    return [{ value: item.modelDefinitionId, label: item.displayName, description: item.providerName, audioTool,
      modelDefinitionId: item.modelDefinitionId, providerId: item.providerConnectionId,
      preset: item.remoteModelId, speechProfile: profile,
      durationControl: profile === ELEVEN_MUSIC_PROFILE, lyricsOnly: profile === MUREKA_SONG_PROFILE,
      ...((audioTool === "music" && !musicModelSupportsInput(item.remoteModelId, "lyrics")) || profile === ELEVEN_MUSIC_PROFILE
        ? { parameters: { music_input: "instrumental" } } : {}),
    }];
  });
  const featured = mode === "music" ? MUSIC_3 : SEED_AUDIO;
  return choices.length ? choices.sort((left, right) => Number(right.preset === featured) - Number(left.preset === featured))
    : [{ value: "", label: "未配置模型", providerId: null, audioTool }];
}

export function selectedSpecialModel(mode: SpecialMode, draft: SpecialDraft, models: readonly SpecialModel[]) {
  const defaultValue = mode === "digitalHuman" ? "fast" : mode === "actionCopy" ? "lively" : "";
  const preferred = draft.model || defaultValue;
  return models.find(item => item.value === preferred) ?? models.find(item => item.preset === preferred && item.providerId)
    ?? models.find(item => item.providerId) ?? models[0]!;
}

export function draftFromSpecialRecord(mode: SpecialMode, record: CreateRecord): SpecialDraft {
  const p = record.parameters;
  const model = p["create_model"];
  const secondary = p["music_lyrics"];
  const voice = p["create_voice"];
  const voiceProvider = p["create_voice_provider"];
  const script = p["create_script"];
  const motion = p["create_motion"];
  const duration = p["duration_seconds"];
  return {
    ...EMPTY_SPECIAL_DRAFT,
    model: typeof model === "string" ? model : record.modelDefinitionId,
    prompt: mode === "digitalHuman" ? typeof script === "string" ? script : "" : record.prompt,
    secondary: mode === "digitalHuman" ? typeof motion === "string" ? motion : record.submittedPrompt ?? ""
      : typeof secondary === "string" ? secondary : "",
    audioMode: p["audio_tool"] === "soundEffect" || p["audio_tool"] === "voiceDesign" ? p["audio_tool"]
      : p["create_audio_mode"] === "reading" ? "reading" : "dubbing",
    role: record.references.find(ref => ref.mediaType === "image") ?? null,
    drive: mode === "actionCopy" ? record.references.find(ref => ref.mediaType === "video") ?? null
      : mode === "digitalHuman" && !script ? record.references.find(ref => ref.mediaType === "audio") ?? null : null,
    references: mode === "audio" ? record.references : [],
    voice: typeof voice === "string" && typeof voiceProvider === "string" ? { id: voice, name: voice, description: "", providerId: voiceProvider }
      : typeof voice === "string" ? CREATION_VOICES.find(item => item.id === voice)
      ?? (mode === "audio" && record.references[0] ? { id: voice, name: record.references[0].name, description: "本地音色", reference: record.references[0] } : null) : null,
    instrumental: p["music_input"] === "instrumental",
    duration: typeof duration === "number" ? duration : null,
    gender: typeof p["create_gender"] === "string" ? p["create_gender"] : "",
    styles: typeof p["create_styles"] === "string" && p["create_styles"] ? p["create_styles"].split("、") : [],
  };
}

function taskCommand(canvasId: string, mode: SpecialMode, model: SpecialModel, prompt: PromptSegment[],
  references: readonly CreateReference[], parameters: SpecialParameters, source = SOURCE_PREFIX + mode): StartGenerationCommand {
  if (!model.providerId) throw new Error("请先配置当前模型的供应商连接。");
  const operation: GenerationOperation = mode === "digitalHuman" || mode === "actionCopy" ? "video_generation" : "speech_generation";
  return {
    clientTaskId: crypto.randomUUID(), canvasId, sourceNodeId: source,
    operation, providerConnectionId: model.providerId, modelDefinitionId: model.modelDefinitionId ?? "",
    generationCount: 1, outputName: SPECIAL_LABELS[mode], prompt, explicitMedia: buildCreateExplicitMedia(references),
    parameters: { create_model: model.value, ...model.parameters, ...parameters },
  };
}

async function startTask(command: StartGenerationCommand, tool?: TaskTool): Promise<string> {
  try {
    return tool ? await invokeDesktop("start_canvas_feature_generation", v.string(), { tool, generation: command })
      : await generationClient.start(command);
  } catch (error) {
    if (command.clientTaskId && await generationClient.getProgress(command.clientTaskId).catch(() => null)) {
      return command.clientTaskId;
    }
    throw error;
  }
}

const text = (value: string): PromptSegment[] => [{ kind: "text", text: value }];

export function usesProviderVoices(model: SpecialModel): boolean {
  return model.speechProfile === ELEVEN_SPEECH_PROFILE || model.speechProfile === DOUBAO_TTS_REQUEST_PROFILE;
}

function voiceParameters(model: SpecialModel, voice: CreationVoice | null) {
  if (!voice) return {};
  if (voice.providerId === model.providerId) return { audio_voice_ids: [voice.id] };
  if (!voice.reference && supportsReferenceAudio(model)) return { audio_voice_directions: [voice.description] };
  return {};
}

function audioPrompt(value: string, refs: readonly CreateReference[]): PromptSegment[] {
  const parts: PromptSegment[] = [];
  let start = 0;
  let used = 0;
  for (const match of value.matchAll(/@(?:音频|audio)(\d+)/giu)) {
    const reference = refs[Number(match[1]) - 1];
    if (!reference) continue;
    parts.push({ kind: "text", text: value.slice(start, match.index) });
    parts.push({ kind: "media_reference", mentionId: `audio-${++used}`, target: referenceTargetOf(reference),
      displayNameSnapshot: reference.name });
    start = match.index + match[0].length;
  }
  return [...parts, { kind: "text", text: value.slice(start) }];
}

async function synthesizeDialogue(canvasId: string, model: SpecialModel, draft: SpecialDraft, onProgress: (label: string) => void) {
  const voice = draft.voice;
  const refs = voice?.reference ? [voice.reference] : [];
  const direction = voice?.reference ? "使用 @音频1 的音色" : voice ? `音色：${voice.description}` : "";
  const prompt = `仅朗读台词，不要加入背景声或旁白。${direction}。\n${draft.prompt.trim()}`;
  const command = taskCommand(canvasId, "audio", model, audioPrompt(prompt, refs), refs,
    { audio_tool: "speech", format: "mp3", ...voiceParameters(model, voice) }, SPEECH_SOURCE);
  const cacheKey = `create-digital-speech:${canvasId}`;
  const identity = JSON.stringify([model.value, model.providerId, draft.prompt, voice?.id, refs.map(referenceTargetOf)]);
  let saved: { identity?: string; taskId?: string } | null = null;
  try { saved = JSON.parse(localStorage.getItem(cacheKey) ?? "null"); } catch { /* A previous draft may have been removed. */ }
  const previousId = saved?.identity === identity ? saved.taskId : undefined;
  let taskId = previousId ?? command.clientTaskId!;
  onProgress("正在合成说话内容…");
  const existing = previousId ? await generationClient.getProgress(previousId).catch(() => null) : null;
  if (existing && (existing.summary.status === "failed" || existing.summary.status === "cancelled")) {
    taskId = crypto.randomUUID();
  }
  localStorage.setItem(cacheKey, JSON.stringify({ identity, taskId }));
  if (existing?.summary.id !== taskId) taskId = await startTask({ ...command, clientTaskId: taskId }, model.tool);
  const path = await waitForSavedCreateAudio(taskId, 6 * 60_000, "说话音频仍在生成。待任务完成后，再点生成可继续使用这段音频。");
  return { kind: "local_file", mediaType: "audio", path, name: "角色对白" } satisfies CreateReference;
}

export async function startSpecialCreation(canvasId: string, mode: SpecialMode, model: SpecialModel, draft: SpecialDraft,
  speechModel: SpecialModel | undefined, onProgress: (label: string) => void): Promise<string> {
  if (mode === "actionCopy") {
    if (!draft.role || !draft.drive) throw new Error("请添加角色和动作视频。");
    return startTask(taskCommand(canvasId, mode, model, [], [draft.role, draft.drive], {}), model.tool);
  }
  if (mode === "digitalHuman") {
    if (!draft.role) throw new Error("请添加角色图片。");
    if (!draft.drive && !speechModel?.providerId) throw new Error("请配置配音模型，或上传驱动音频。");
    const drive = draft.drive ?? await synthesizeDialogue(canvasId, speechModel!, draft, onProgress);
    onProgress("正在提交数字人视频…");
    return startTask(taskCommand(canvasId, mode, model, text(draft.secondary.trim()), [draft.role, drive], {
      ...(draft.drive ? {} : { create_script: draft.prompt }),
      create_motion: draft.secondary,
      ...(draft.voice ? { create_voice: draft.voice.id } : {}),
    }), model.tool);
  }
  if (mode === "music") {
    const useLyrics = !(draft.instrumental || model.parameters?.["music_input"] === "instrumental");
    const directions = [...draft.styles, ...(useLyrics && draft.gender ? [draft.gender] : [])];
    const description = [draft.prompt, ...directions].filter(Boolean).join("，");
    const requestPrompt = model.lyricsOnly ? draft.secondary : description;
    return startTask(taskCommand(canvasId, mode, model, text(requestPrompt), [], {
      audio_tool: "music", music_input: useLyrics ? "lyrics" : "instrumental",
      create_prompt: draft.prompt, create_request_prompt: requestPrompt,
      create_styles: draft.styles.join("、"), create_gender: draft.gender,
      ...(useLyrics && draft.secondary.trim() ? { music_lyrics: draft.secondary.trim() } : {}),
      ...(model.durationControl && draft.duration !== null
        ? { duration_seconds: draft.duration, music_length_ms: draft.duration * 1000 } : {}),
      ...(model.lyricsOnly && description ? { music_style: description } : {}),
    }), model.tool);
  }
  if (model.audioTool === "soundEffect" || model.audioTool === "voiceDesign") {
    return startTask(taskCommand(canvasId, mode, model, text(draft.prompt.trim()), [], {
      audio_tool: model.audioTool, create_audio_mode: draft.audioMode, create_prompt: draft.prompt,
    }));
  }
  const voice = draft.voice;
  const reading = draft.audioMode === "reading";
  const refs = reading ? voice?.reference ? [voice.reference] : [] : draft.references;
  const spoken = !reading || model.preset !== SEED_AUDIO ? draft.prompt
    : `只朗读以下文字，保留停顿，不添加背景声。${voice?.reference ? "音色参考 @音频1。" : voice ? voice.description + "。" : ""}\n${draft.prompt}`;
  return startTask(taskCommand(canvasId, mode, model, audioPrompt(spoken, refs), refs, {
    audio_tool: "speech", create_audio_mode: draft.audioMode, create_prompt: draft.prompt, create_request_prompt: spoken,
    ...voiceParameters(model, voice),
    ...(voice ? { create_voice: voice.id, ...(voice.providerId ? { create_voice_provider: voice.providerId } : {}) } : {}),
  }), model.tool);
}

export async function replaySpecialCreation(canvasId: string, mode: SpecialMode, model: SpecialModel, record: CreateRecord) {
  const frozen = record.parameters["create_request_prompt"];
  const instruction = typeof frozen === "string" ? frozen : record.submittedPrompt ?? record.prompt;
  const motion = record.parameters["create_motion"];
  const voice = record.parameters["create_voice"];
  const voiceProvider = record.parameters["create_voice_provider"];
  const prompt = mode === "audio" ? audioPrompt(instruction, record.references) : mode === "actionCopy" ? []
    : text(mode === "digitalHuman" && typeof motion === "string" ? motion : instruction);
  return startTask(taskCommand(canvasId, mode, model, prompt, record.references, {
    ...record.parameters,
    ...(typeof voice === "string" && voiceProvider === model.providerId && usesProviderVoices(model)
      ? voiceParameters(model, { id: voice, name: voice, description: "", providerId: voiceProvider }) : {}),
  }), model.tool);
}
