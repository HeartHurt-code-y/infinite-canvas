import styling from "../../../shared/character-studio-styling.json";
import makeup from "../../../shared/character-studio-makeup.json";

const ORIGINAL_CATALOG_ROOT = "https://libtv-res.liblib.art/character-studio/liblibtv-character-studio-cdn-2026-09-21/";
const CATALOG_ROOT = "/creation-square/role-editor/";
export type StylingKind = "hair" | "makeup" | "outfit";
export type MakeupCategory = keyof typeof makeup;

export const STYLING_LABELS = { hair: "发型", makeup: "妆容", outfit: "服装" } as const;
export const STYLING_KINDS = Object.keys(STYLING_LABELS) as StylingKind[];
export const MAKEUP_CATEGORIES = Object.keys(makeup) as MakeupCategory[];
export const HAIR_COLORS = ["#0b0b0b", "#23170b", "#5c3518", "#80512d", "#ac7650", "#d2a27d", "#6c5a4e", "#818181", "#d8d0c4", "#f0e2c8"];
export const LIP_COLORS = ["#662630", "#8f3341", "#b24454", "#c85f6a", "#8e3b52", "#9d5266", "#b56f71", "#d28b8a", "#6f3541", "#d3a29f"];

export interface StylingTile {
  readonly id: string;
  readonly name: string;
  readonly variant: string;
  readonly url: string;
}

const categoryLabels: Record<string, string> = { "玄幻仙侠": "仙侠", "科幻未来": "科幻", "古代": "古风" };
export const STYLING_CATALOG = styling.map(({ kind, category, gender, items }) => ({
  kind, category: categoryLabels[category] ?? category, gender,
  items: items.map(([variant, id]) => ({ id: id!, variant: variant!, name: variant!.replace(/_\d+$/, ""),
    url: `${CATALOG_ROOT}styling/catalog/${id}.jpg` })),
}));

function makeupImage(id: string) {
  return `${CATALOG_ROOT}makeup/${id}.jpg`;
}

export function makeupTiles(category: MakeupCategory): readonly StylingTile[] {
  return makeup[category].map(([name, id, previewId]) => ({ name: name!, variant: name!, id: id!, url: makeupImage(previewId ?? id!) }));
}

export interface MakeupSelection {
  readonly id: string;
  readonly strength: number;
  readonly color?: string;
}

export interface CharacterStyling {
  readonly presets: Partial<Record<StylingKind, string>>;
  readonly makeup: Partial<Record<MakeupCategory, MakeupSelection>>;
}

export const EMPTY_STYLING: CharacterStyling = { presets: {}, makeup: {} };

export function findStylingTile(kind: StylingKind, id: string | undefined) {
  return STYLING_CATALOG.find(group => group.kind === kind && group.items.some(item => item.id === id))?.items.find(item => item.id === id);
}

export function decodeCharacterStyling(value: unknown): CharacterStyling {
  if (!value || typeof value !== "object") return EMPTY_STYLING;
  const input = value as Partial<CharacterStyling>;
  const presets: CharacterStyling["presets"] = {};
  const selections: CharacterStyling["makeup"] = {};
  for (const kind of STYLING_KINDS) {
    const tile = findStylingTile(kind, input.presets?.[kind]);
    if (tile) presets[kind] = tile.id;
  }
  for (const category of MAKEUP_CATEGORIES) {
    const selected = input.makeup?.[category];
    if (!selected || !makeupTiles(category).some(item => item.id === selected.id) || !Number.isFinite(selected.strength)) continue;
    const color = typeof selected.color === "string" && /^#[0-9a-f]{6}$/i.test(selected.color) ? selected.color : null;
    selections[category] = { id: selected.id, strength: Math.max(0, Math.min(100, selected.strength)), ...(color ? { color } : {}) };
  }
  return { presets, makeup: selections };
}

export function characterStylingInstructions(styling: CharacterStyling) {
  const presets = STYLING_KINDS.flatMap(kind => {
    const preset = findStylingTile(kind, styling.presets[kind]);
    return preset ? [`${STYLING_LABELS[kind]}：${preset.name}`] : [];
  });
  const details = MAKEUP_CATEGORIES.flatMap(category => {
    const selection = styling.makeup[category];
    const tile = makeupTiles(category).find(item => item.id === selection?.id);
    return tile && selection ? [`${category}：${tile.name}，强度 ${selection.strength}%${selection.color ? `，色值 ${selection.color}` : ""}`] : [];
  });
  return [...presets, ...details];
}

const bundledPaths = new Map<string, string>([
  ...STYLING_CATALOG.flatMap(group => group.items.map(item => [item.url, item.url] as const)),
  ...MAKEUP_CATEGORIES.flatMap(category => makeupTiles(category).map(item => [makeupImage(item.id), item.url] as const)),
]);

export function bundledCharacterStylingPath(value: string) {
  const local = value.startsWith(ORIGINAL_CATALOG_ROOT) ? CATALOG_ROOT + value.slice(ORIGINAL_CATALOG_ROOT.length) : value;
  return bundledPaths.get(local);
}
