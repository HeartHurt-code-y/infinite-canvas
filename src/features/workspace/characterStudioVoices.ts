import catalog from "../../../shared/character-studio-voices.json";

const SOURCE_ROOT = "https://libtv-res.liblib.art/";
const VOICE_ROOT = "/creation-square/voices/";
export const VOICE_AGES = { Youth: "青年", Adult: "成年", Child: "儿童", Elder: "老年" } as const;
export const VOICE_GENDERS = { Male: "男", Female: "女", Character: "角色" } as const;

export const CHARACTER_VOICES = catalog.map(([name, rawLanguage, gender, age, path]) => {
  const [, language, accent] = /^([^()]+)(?:\(([^()]+)\))?$/.exec(rawLanguage ?? "") ?? [];
  const genderLabel = gender && VOICE_GENDERS[gender as keyof typeof VOICE_GENDERS];
  return { id: path!, name: name!, gender: gender ?? "", age: age ?? "", language: language ?? "", accent: accent ?? "",
    description: [rawLanguage, genderLabel].filter(Boolean).join(" · "), previewUrl: VOICE_ROOT + path!.split("/").at(-1) };
});

const publicSamples = new Set(CHARACTER_VOICES.map(voice => voice.previewUrl));
const originalSamples = new Map(CHARACTER_VOICES.map(voice => [SOURCE_ROOT + voice.id, voice.previewUrl]));

export function characterVoiceSampleUrl(value: string) {
  const local = originalSamples.get(value) ?? value;
  if (!publicSamples.has(local)) throw new Error("音色样本地址无效。");
  return local;
}
