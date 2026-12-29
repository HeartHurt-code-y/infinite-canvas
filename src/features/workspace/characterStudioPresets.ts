import type { CharacterLook } from "./characterStudioModel";

const BUNDLED_CHARACTERS = "/creation-square/characters/";

export function bundledCharacterPath(id: string) {
  const studio = /^character-studio\/(\d{2})_transparent_full_body_v1\.png$/.exec(id);
  if (studio) return BUNDLED_CHARACTERS + "studio/" + studio[1] + ".webp";
  const classic = /^tool\/character\/(\d{3})_full_body_t\.png$/.exec(id);
  return classic ? BUNDLED_CHARACTERS + "classic/" + classic[1] + ".webp" : undefined;
}

const studioNames = [
  "清冷仙侠", "逍遥公子", "暗黑权贵", "世家嫡女", "冷峻女帝", "深宫宠妃", "时尚", "时尚", "新中式", "新中式",
  "初恋甜妹", "元气甜妹", "青春美剧", "青春美剧", "青春男生", "青春女生", "职场男生", "职场女生", "复古男生", "复古女生",
  "超现实怪诞", "时尚怪诞", "滑稽怪诞", "前卫怪诞", "滑稽怪诞", "牛魔王", "马面将军", "蛙太守", "猪员外", "鹰王",
  "狐三娘", "貔貅", "少年主角", "游泳少女", "乡间少女", "冒险少年", "小男孩", "老爷爷", "国漫少女", "国漫少年",
  "乡土少年", "小镇女孩", "职场男士", "职场女士", "港片男主", "港片女主", "亚洲少年", "欧美少年",
];

const classicNames = [
  [3, "甜妹/清新少女"], [1, "霸总/精英大佬"], [2, "温柔熟男/理想男友"], [4, "清冷千金/白切黑女主"], [5, "古风男主"], [6, "古风女主"],
  [7, "恶毒女配/白莲花"], [10, "正派长辈/父"], [11, "正派长辈/母"], [12, "反派长辈/势利亲戚"], [13, "反派长辈/势利亲戚"],
  [14, "生活方式普通人"], [15, "生活方式普通人"], [16, "时尚感亚洲男生"], [18, "时尚感亚洲女生"], [22, "时尚感欧美男生"], [21, "时尚感欧美女生"],
  [8, "小男孩"], [9, "小女孩"], [19, "时尚感亚洲女生"], [20, "时尚感亚洲女生"], [17, "时尚感亚洲男生"], [23, "时尚感欧美女生"],
] as const;

export const CHARACTER_STUDIO_PRESETS = [
  ...studioNames.map((name, index) => ({ name, number: index + 1, path: `character-studio/${String(index + 1).padStart(2, "0")}_transparent_full_body_v1.png` })),
  ...classicNames.map(([id, name]) => ({ name, number: 0, path: `tool/character/${String(id).padStart(3, "0")}_full_body_t.png` })),
].map(({ name, path, number }) => ({
  id: path, name,
  look: {
    gender: /少女|女主|甜妹|女生|女士|游泳|女孩|女配|女帝|嫡女|宠妃|狐三娘|\/母/.test(name) || [8, 10, 14].includes(number) ? "女"
      : /男|少年|公子|霸总|老爷爷|\/父|将军/.test(name) || [1, 3, 7, 9, 13].includes(number) ? "男" : "中性",
    age: /小男孩|小女孩/.test(name) ? "儿童" : /少年/.test(name) ? "少年" : /老爷爷|长辈/.test(name) ? "老年" : "青年",
    region: /欧美|美剧/.test(name) ? "美洲" : "东亚",
  } satisfies CharacterLook,
  source: { label: name, presetUrl: bundledCharacterPath(path)!, src: bundledCharacterPath(path)! },
}));

export type CharacterStudioPreset = typeof CHARACTER_STUDIO_PRESETS[number];
