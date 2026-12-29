import { useState } from "react";
import {
  HAIR_COLORS, LIP_COLORS, MAKEUP_CATEGORIES, STYLING_CATALOG, STYLING_LABELS, makeupTiles,
  type CharacterStyling, type MakeupCategory, type MakeupSelection, type StylingKind, type StylingTile,
} from "./characterStudioStyling";

const CATEGORY_ORDER: Record<StylingKind, readonly string[]> = {
  hair: ["现代", "古风", "民国", "仙侠", "科幻", "民族", "儿童"],
  outfit: ["现代", "古风", "仙侠", "民国", "科幻", "礼服", "民族"],
  makeup: ["现代", "欧美时尚", "国潮", "特效", "儿童", "古风", "民国"],
};

function StylingTiles({ items, selected, label, disabled, onSelect, showClear, portrait }: {
  readonly items: readonly StylingTile[];
  readonly selected?: string | undefined;
  readonly label: string;
  readonly disabled: boolean;
  readonly onSelect: (id: string) => void;
  readonly showClear?: boolean;
  readonly portrait?: boolean;
}) {
  return <div className="character-studio__styling-tiles" data-portrait={portrait} role="group" aria-label={label}>
    {showClear ? <button type="button" aria-pressed={!selected} disabled={disabled} onClick={() => onSelect("")}><span>无</span></button> : null}
    {items.map(tile => <button key={tile.id} type="button" disabled={disabled} aria-label={tile.variant.replace(/_(\d+)$/, " $1")}
      aria-pressed={tile.id === selected} onClick={() => onSelect(tile.id === selected && !showClear ? "" : tile.id)}>
      <img src={tile.url} loading="lazy" decoding="async" alt="" draggable={false} /><span>{tile.name}</span>
    </button>)}
  </div>;
}

function ColorPalette({ label, colors, value, disabled, onSelect }: {
  readonly label: string;
  readonly colors: readonly string[];
  readonly value: string;
  readonly disabled: boolean;
  readonly onSelect: (value: string) => void;
}) {
  const valid = /^#[0-9a-f]{6}$/i.test(value);
  return <fieldset className="character-studio__palette" disabled={disabled}>
    <legend>{label}</legend>
    <div>
      {colors.map((color, index) => <button key={color} type="button" aria-pressed={value === color}
        aria-label={`${label} ${index + 1}`} data-tooltip={color} style={{ backgroundColor: color }} onClick={() => onSelect(value === color ? "" : color)} />)}
      <input type="color" aria-label={`自定义${label}`} data-tooltip={`自定义${label}`} value={valid ? value : colors[0]!}
        onChange={event => onSelect(event.currentTarget.value)} />
    </div>
  </fieldset>;
}

interface StylingControlsProps {
  readonly gender: string;
  readonly styling: CharacterStyling;
  readonly hairColor: string;
  readonly lipColor: string;
  readonly disabled: boolean;
  readonly outfit: boolean;
  readonly onPreset: (kind: StylingKind, id: string) => void;
  readonly onColor: (kind: "hairColor" | "lipColor", value: string) => void;
}

function PresetGroup({ kind, gender, selected, disabled, onSelect }: {
  readonly kind: StylingKind;
  readonly gender: string;
  readonly selected: string | undefined;
  readonly disabled: boolean;
  readonly onSelect: (id: string) => void;
}) {
  const groups = STYLING_CATALOG.filter(group => group.kind === kind && (!gender || group.gender === gender || group.gender === "通用"));
  const allGroups = groups.length ? groups : STYLING_CATALOG.filter(group => group.kind === kind);
  const available = new Set(allGroups.map(group => group.category));
  const categories = CATEGORY_ORDER[kind].filter(name => available.delete(name)).concat([...available]);
  const [category, setCategory] = useState(() => allGroups.find(group => group.items.some(tile => tile.id === selected))?.category ?? "现代");
  const active = categories.includes(category) ? category : categories[0];
  const items = [...new Map(allGroups.filter(group => group.category === active).flatMap(group => group.items).map(item => [item.id, item])).values()];
  return <section className="character-studio__choice-group">
    <h3>{STYLING_LABELS[kind]}</h3>
    <div className="character-studio__catalog-tabs" role="group" aria-label={`${STYLING_LABELS[kind]}分类`}>
      {categories.map(name => <button key={name} type="button" disabled={disabled} aria-pressed={name === active}
        onClick={() => setCategory(name)}>{name}</button>)}
    </div>
    <StylingTiles label={STYLING_LABELS[kind]} items={items} selected={selected} disabled={disabled} onSelect={onSelect} portrait={kind === "outfit"} />
  </section>;
}

export function CharacterStylingControls({ gender, styling, hairColor, lipColor, outfit, disabled, onPreset, onColor }: StylingControlsProps) {
  return outfit ? <PresetGroup kind="outfit" gender={gender} selected={styling.presets.outfit} disabled={disabled} onSelect={id => onPreset("outfit", id)} /> : <>
    <PresetGroup kind="hair" gender={gender} selected={styling.presets.hair} disabled={disabled} onSelect={id => onPreset("hair", id)} />
    <ColorPalette label="发色" colors={HAIR_COLORS} value={hairColor} disabled={disabled} onSelect={value => onColor("hairColor", value)} />
    <PresetGroup kind="makeup" gender={gender} selected={styling.presets.makeup} disabled={disabled} onSelect={id => onPreset("makeup", id)} />
    <ColorPalette label="口红" colors={LIP_COLORS} value={lipColor} disabled={disabled} onSelect={value => onColor("lipColor", value)} />
  </>;
}

export function CharacterMakeupControls({ styling, disabled, onChange }: {
  readonly styling: CharacterStyling;
  readonly disabled: boolean;
  readonly onChange: (value: CharacterStyling["makeup"], category: MakeupCategory) => void;
}) {
  const [category, setCategory] = useState(() => MAKEUP_CATEGORIES.find(name => styling.makeup[name]) ?? MAKEUP_CATEGORIES[0]!);
  const selection = styling.makeup[category];
  const setSelection = (value?: MakeupSelection) => {
    const next = { ...styling.makeup };
    if (value) next[category] = value;
    else delete next[category];
    onChange(next, category);
  };
  return <section className="character-studio__choice-group">
    <h3>妆容素材 <i aria-label="生成后生效" data-tooltip="生成后生效">ⓘ</i></h3>
    <div className="character-studio__catalog-tabs" role="group" aria-label="妆容分类">
      {MAKEUP_CATEGORIES.map(name => <button key={name} type="button" disabled={disabled} aria-pressed={name === category}
        onClick={() => setCategory(name)}>{name}</button>)}
    </div>
    <StylingTiles label={category} items={makeupTiles(category)} selected={selection?.id} disabled={disabled} showClear
      onSelect={id => setSelection(id ? { ...selection, id, strength: selection?.strength ?? 70 } : undefined)} />
    {selection ? <>
      <ColorPalette label="颜色" colors={category === "眉毛" || category === "眼线" ? HAIR_COLORS.slice(0, 5) : LIP_COLORS}
        value={selection.color ?? ""} disabled={disabled} onSelect={color => setSelection({ id: selection.id, strength: selection.strength, ...(color ? { color } : {}) })} />
      <label className="character-studio__slider"><span>妆容强度<output>{selection.strength}</output></span>
        <input aria-label="妆容强度" type="range" min={0} max={100} disabled={disabled} value={selection.strength}
          onChange={event => setSelection({ ...selection, strength: event.currentTarget.valueAsNumber })} />
      </label>
    </> : null}
  </section>;
}
