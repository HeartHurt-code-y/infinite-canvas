import { toMediaSrc } from "../../lib/backend";
import type { BrandModelProfile } from "../../lib/brandModels";
import { VIDEO_EFFECT_TEMPLATES, type VideoEffectTemplate } from "../../lib/videoEffectTemplates";
import { characterReferenceVersion, characterVersionInfo, type CharacterLook } from "./characterStudioModel";
import { CHARACTER_STUDIO_PRESETS, type CharacterStudioPreset } from "./characterStudioPresets";
import type { CanvasPromptPreset } from "./canvasPromptPresetShelf";
import type { CharacterVoice } from "./CharacterVoicePicker";
import type { SquareGuidance, SquareGuidanceKind } from "./creationSquareGuidance";
import type { SquarePalette } from "./creationSquarePalettes";

export const squareTabs = [
  { id: "character", label: "角色", official: "官方角色库", search: "搜索人物" },
  { id: "style", label: "风格", official: "官方风格", search: "搜索风格" },
  { id: "palette", label: "配色", official: "官方配色", search: "搜索配色" },
  { id: "composition", label: "构图", official: "官方构图", search: "搜索构图" },
  { id: "rhythm", label: "节奏", official: "官方节奏", search: "搜索节奏" },
  { id: "effect", label: "特效", official: "官方特效", search: "搜索特效" },
  { id: "prompt", label: "提示词", official: "官方提示词库", search: "搜索提示词" },
] as const;

export type SquareCategory = (typeof squareTabs)[number]["id"];
export type SquareCharacterSource = CharacterStudioPreset | BrandModelProfile;
export type SquareCharacterEditor = { kind: "create" } | { kind: "edit"; item: SquareCharacterSource };

interface SquareCardIdentity { readonly id: string; readonly name: string }
interface SquareCharacter extends SquareCardIdentity {
  readonly category: "character";
  readonly character: SquareCharacterSource;
  readonly image?: string;
  readonly compactImage?: string;
  readonly gallery: readonly { label: string; src: string }[];
  readonly voice?: CharacterVoice;
  readonly look: CharacterLook;
  readonly description: string;
}
export interface SquareGuide extends SquareCardIdentity {
  readonly category: SquareGuidanceKind;
  readonly guide: SquareGuidance;
  readonly image?: string | undefined;
  readonly palette?: SquarePalette | undefined;
}
interface SquareEffect extends SquareCardIdentity {
  readonly category: "effect";
  readonly effect: VideoEffectTemplate;
  readonly image: string;
}
interface SquarePrompt extends SquareCardIdentity {
  readonly category: "prompt";
  readonly prompt: CanvasPromptPreset;
  readonly mine: boolean;
}
export type SquareItem = SquareCharacter | SquareGuide | SquareEffect | SquarePrompt;

const characterGallery = [
  ["全身", "-full"], ["人像", "-face"], ["表情", "-expression"], ["三视图", "-sheet"],
] as const;

export const squareCharacters: readonly SquareCharacter[] = CHARACTER_STUDIO_PRESETS.map(character => {
  const image = character.source.src;
  const gallery = [{ label: "预览", src: image }];
  const isStudioPreset = character.id.startsWith("character-studio/");
  if (isStudioPreset) {
    gallery.push(...characterGallery.map(([label, suffix]) => ({
      label, src: image.replace("/studio/", "/preview/").replace(".webp", suffix + ".webp"),
    })));
  }
  return { category: "character", id: character.id, name: character.name, character, image, gallery,
    ...(isStudioPreset ? { compactImage: image.replace("/studio/", "/compact-150/") } : {}),
    look: character.look, description: character.name };
});

export function squarePersonalCharacters(profiles: readonly BrandModelProfile[]): SquareCharacter[] {
  return profiles.flatMap(character => {
    if (character.archived) return [];
    const version = characterReferenceVersion(character.versions, character.currentVersionId);
    const gallery = (version?.references ?? []).map(reference => ({ label: reference.label, src: toMediaSrc(reference.path) }));
    const image = gallery[0]?.src;
    const { description, look } = characterVersionInfo(version?.description ?? "");
    return [{ category: "character", id: character.id, name: character.name, character, gallery, description, look, ...(image ? { image } : {}) }];
  });
}

export function squareGuideCards(guides: readonly SquareGuidance[]): SquareGuide[] {
  return guides.map(guide => ({ category: guide.kind, id: guide.id, name: guide.name, image: guide.image, guide }));
}

export function squarePaletteCards(palettes: readonly SquarePalette[]): SquareGuide[] {
  return palettes.map(palette => ({
    category: "palette", id: palette.id, name: palette.name, image: palette.cover, palette,
    guide: { kind: "palette", id: palette.id, name: palette.name, colors: palette.colors, instruction: "", image: palette.cover },
  }));
}

export const squareEffects: readonly SquareEffect[] = [...VIDEO_EFFECT_TEMPLATES].sort((a, b) => a.squareOrder - b.squareOrder).map(effect => ({
  category: "effect", id: String(effect.versionId), name: effect.name, image: effect.image, effect,
}));

export function squarePromptCards(prompts: readonly CanvasPromptPreset[], mine: boolean): SquarePrompt[] {
  return prompts.map(prompt => ({ category: "prompt", id: prompt.id, name: prompt.name, prompt, mine }));
}
