import catalog from "../../../shared/canvas-audio-models.json";
import type { ConfiguredModel, ProviderCatalogEntry } from "../../lib/backend";
import { DOUBAO_TTS_REQUEST_PROFILE, DOUBAO_VOICE_ADAPTER_ID, GATEWAY_TTS_REQUEST_PROFILE, speechRequestProfile } from "../../lib/providerAdapters";
import type { AudioNodeConfig, NodeModelSelection } from "./workspaceModel";

export type AudioTool = "speech" | "music" | "soundEffect" | "voiceDesign";
export type AudioMusicInput = "instrumental" | "lyrics";
export type AudioExpression = "calm" | "natural" | "rich";
type AudioModelSlot = AudioTool | "instrumental";

export type AudioVoiceChoice = {
  readonly id: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly previewUrl?: string | undefined;
  readonly assetId?: string | undefined;
  readonly providerId?: string | undefined;
  readonly direction?: string | undefined;
};

export interface AudioStudioDraft {
  readonly tool?: AudioTool;
  readonly musicInput?: AudioMusicInput;
  readonly models?: Partial<Record<AudioModelSlot, NodeModelSelection>>;
  readonly expression?: AudioExpression;
  readonly speechVoices?: readonly AudioVoiceChoice[];
  readonly musicStyles?: readonly string[];
  readonly musicVoice?: string;
  readonly murekaVocalId?: string;
  readonly musicReference?: string;
  readonly musicDuration?: number;
  readonly soundDuration?: number;
  readonly soundLoop?: boolean;
  readonly submission?: { readonly id: string; readonly signature: string } | undefined;
}

export const AUDIO_TOOLS = [
  { value: "speech", label: "配音旁白" },
  { value: "music", label: "音乐配乐" },
  { value: "soundEffect", label: "音效" },
  { value: "voiceDesign", label: "音色生成" },
] as const;

export const AUDIO_EXPRESSIONS = [
  { value: "calm", label: "平静" },
  { value: "natural", label: "自然" },
  { value: "rich", label: "丰富" },
] as const;

export const AUDIO_STUDIO_LANGUAGES = [
  { value: "zh", label: "中文" }, { value: "en", label: "英文" },
  { value: "ja", label: "日语" }, { value: "ko", label: "韩语" },
  { value: "es-MX", label: "西班牙语（墨西哥）" }, { value: "de", label: "德语" },
  { value: "fr", label: "法语" }, { value: "pt-BR", label: "葡萄牙语（巴西）" },
  { value: "th", label: "泰语" }, { value: "id", label: "印尼语" },
  { value: "vi", label: "越南语" }, { value: "ms", label: "马来语" },
  { value: "ar", label: "阿拉伯语" }, { value: "es-ES", label: "西班牙语（西班牙）" },
  { value: "pt-PT", label: "葡萄牙语（葡萄牙）" }, { value: "fil", label: "菲律宾语" },
  { value: "it", label: "意大利语" }, { value: "ru", label: "俄语" },
  { value: "nl", label: "荷兰语" }, { value: "pl", label: "波兰语" },
  { value: "tr", label: "土耳其语" },
] as const;

export const AUDIO_SFX_PRESETS = [
  ["脚步声", "安静的房间里，脚步由远及近，每一步都清晰可辨。"],
  ["开门声", "厚重木门缓慢打开，铰链发出绵长的吱呀声。"],
  ["雨声", "细密雨滴落在窗玻璃上，远处有轻柔持续的雨幕声。"],
  ["风声", "风从窗缝吹过，伴随树叶一阵阵沙沙作响。"],
  ["键盘敲击", "近距离录制的机械键盘敲击，轻快、有节奏。"],
  ["玻璃碎裂", "玻璃落在地面上迅速碎裂，细小碎片散落。"],
] as const;

export const AUDIO_MUSIC_STYLES = [
  ["Gospel", "层叠合唱与呼应式旋律", "Gospel"],
  ["House", "四拍鼓点与循环律动", "House"],
  ["J-POP", "鲜明旋律和细腻的情绪起伏", "J-POP"],
  ["K-POP", "强节奏与饱满的舞台感", "K-POP"],
  ["LO-FI", "柔和节拍与复古质感", "LO-FI"],
  ["R&B", "松弛的律动与细腻的和声", "R&B"],
  ["拉丁", "明亮的切分节奏与舞蹈律动", "Latin"],
  ["摇滚", "电吉他与有力的鼓点", "Rock"],
  ["民谣", "原声乐器和叙事旋律", "Folk"],
  ["氛围音乐", "缓慢铺展的空间感", "Ambient"],
  ["流行音乐", "清晰节拍和易记的旋律", "Pop"],
  ["爵士", "丰富和声与即兴感", "Jazz"],
  ["古典", "克制、层次分明的声部", "Classical"],
  ["电影配乐", "随画面变化的情绪与动态", "Cinematic score"],
  ["电子", "合成器纹理与电子节拍", "Electronic"],
  ["嘻哈", "低音和具有律动的鼓点", "Hip hop"],
] as const;

const contracts: Readonly<Record<string, {
  tool: string;
  profile: string;
  adapter: string;
  name: string;
  musicInput?: string;
}>> = catalog;

export const MUREKA_SONG_PROFILE = contracts["mureka-8"]!.profile;
export const MOYU_SEED_SFX_PROFILE = contracts["moyu-seed-audio-sfx"]!.profile;
export const ATLAS_SEED_AUDIO_PROFILE = contracts["bytedance/seed-audio-1.0"]!.profile;
export const ELEVEN_SPEECH_PROFILE = contracts["eleven_v3"]!.profile;
export const ELEVEN_MUSIC_PROFILE = contracts["music_v2_5"]!.profile;

export function canSaveAsAudioVoice(modelId: string | null | undefined): boolean {
  if (!modelId) return false;
  const tool = contracts[modelId]?.tool;
  return tool === "voiceDesign" || tool === "speech" || modelId.startsWith("seed-audio");
}

export function audioToolForModel(model: ConfiguredModel, adapter: string): AudioTool | undefined {
  if (!model.operations.includes("speech_generation")) return undefined;
  const profile = speechRequestProfile(model.operationSchema);
  if (adapter === "moyu_v1" && profile === GATEWAY_TTS_REQUEST_PROFILE) return "speech";
  if (adapter === DOUBAO_VOICE_ADAPTER_ID && profile === DOUBAO_TTS_REQUEST_PROFILE) return "speech";
  const contract = contracts[model.remoteModelId];
  return contract?.adapter === adapter && contract.profile === profile ? contract.tool as AudioTool : undefined;
}

export function audioModeSlot(tool: AudioTool, input: AudioMusicInput): AudioModelSlot {
  return tool === "music" && input === "instrumental" ? "instrumental" : tool;
}

export function musicModelSupportsInput(remoteModelId: string, input: AudioMusicInput): boolean {
  const supportedInput = contracts[remoteModelId]?.musicInput;
  return !supportedInput || supportedInput === input;
}

export function audioStudioModels(
  providers: readonly ProviderCatalogEntry[], tool: AudioTool, input: AudioMusicInput,
) {
  return providers.flatMap((entry) => !entry.provider.enabled || entry.provider.paused ? [] : entry.models.flatMap((model) => {
    if (audioToolForModel(model, entry.provider.adapterId) !== tool) return [];
    if (tool === "music" && !musicModelSupportsInput(model.remoteModelId, input)) return [];
    const label = contracts[model.remoteModelId]?.name ??
      (model.remoteModelId === "seed-audio-1.0" ? "Seed Audio 1.0" : model.displayName);
    return [{ model, provider: entry.provider, label, selection: {
      providerId: entry.provider.id, modelDefinitionId: model.definitionId,
    } }];
  }));
}

export function audioModelKey(value: NodeModelSelection) {
  return `${value.providerId}::${value.modelDefinitionId}`;
}

export function audioStudioSelection(config: AudioNodeConfig, providers: readonly ProviderCatalogEntry[]) {
  const tool = config.studio?.tool ?? "speech";
  const input = config.studio?.musicInput ?? "instrumental";
  const models = audioStudioModels(providers, tool, input);
  const explicit = config.studio?.models?.[audioModeSlot(tool, input)];
  const legacy = tool === "speech" ? config.modelSelection : undefined;
  const selected = explicit ?? (legacy?.providerId && legacy.modelDefinitionId ? legacy : undefined);
  return selected ? models.find(item => audioModelKey(item.selection) === audioModelKey(selected)) : models[0];
}

export function audioStudioPlaceholder(tool: AudioTool, input: AudioMusicInput) {
  if (tool === "voiceDesign") return "用 20～1000 字描述你想要的音色，每次生成一段试听音频";
  if (tool === "soundEffect") return "描述你想要的声音，例如「木门缓慢推开的吱呀声」";
  if (tool === "music") return input === "lyrics" ? "输入歌词，生成的歌曲将演唱这段歌词" : "描述您想要的音乐";
  return "描述你想要的音频效果，可用 @ 引用音频";
}

export function audioStudioParameters(config: AudioNodeConfig, profile: string): Record<string, unknown> {
  const draft = config.studio;
  const tool = draft?.tool ?? "speech";
  return {
    audio_tool: tool,
    ...(tool === "speech" ? {
      language: config.language,
      ...(config.language !== "zh" ? {
        audio_language_label: AUDIO_STUDIO_LANGUAGES.find(item => item.value === config.language)?.label,
      } : {}),
      audio_expression: draft?.expression ?? "natural",
      ...(profile === GATEWAY_TTS_REQUEST_PROFILE ? {
        sample_rate: config.sampleRate,
        format: config.format,
        voice_setting_speed: config.voiceSettingSpeed,
        voice_setting_pitch: config.voiceSettingPitch,
        voice_setting_vol: config.voiceSettingVolume,
      } : {}),
      audio_voice_ids: draft?.speechVoices?.filter(voice => !voice.assetId && !voice.direction).map(voice => voice.id) ?? [],
      audio_voice_directions: draft?.speechVoices?.flatMap(voice => voice.direction ? [voice.direction] : []) ?? [],
    } : {}),
    ...(tool === "music" ? {
      music_input: draft?.musicInput ?? "instrumental",
      music_styles: draft?.musicStyles?.map(style => AUDIO_MUSIC_STYLES.find(item => item[0] === style)?.[2] ?? style) ?? [],
      ...(draft?.musicInput === "lyrics" ? {
        music_vocal_id: (profile === MUREKA_SONG_PROFILE ? draft?.murekaVocalId : draft?.musicVoice)?.trim() ?? "",
      } : {}),
      ...(profile === MUREKA_SONG_PROFILE ? { music_reference_id: draft?.musicReference?.trim() ?? "" } : {}),
      ...(profile === ELEVEN_MUSIC_PROFILE && draft?.musicDuration ? { music_length_ms: draft.musicDuration * 1000 } : {}),
    } : {}),
    ...(tool === "soundEffect" ? {
      ...(draft?.soundDuration ? { duration_seconds: draft.soundDuration } : {}),
      ...(profile === MOYU_SEED_SFX_PROFILE ? { audio_expression: draft?.expression ?? "natural" } : {
        loop: draft?.soundLoop ?? false,
        prompt_influence: draft?.expression === "calm" ? 0.15 : draft?.expression === "rich" ? 0.65 : 0.3,
      }),
    } : {}),
  };
}
