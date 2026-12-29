import { moyuKlingLongSkill } from "./modelCapabilities";

// 根据 Kling Image 4.0 官方使用手册、提示词指南和用户提供的图片提示词资料整理。
// https://kling.ai/document-api/api/usage-guide/kling-image-4-0
// https://kling.ai/document-api/api/usage-guide/kling-image-4-0-prompt-guide
const KLING_PROMPT_SKILLS = {
  image: {
    label: "通用生图",
    guidance: "主体放在开头，用外形、姿态或具体物件锁定主要画面。摄影按需求交代拍摄距离、机位、遮挡和景深。写实画面可保留自然阴影、前景遮挡或局部失焦，光向和投影保持一致。",
  },
  poster: {
    label: "海报 / 封面",
    guidance: "交代海报用途、主视觉、主色和文案区域。逐项用引号锁定可见的标题、副标题及小字，写清字形、相对字号、颜色、对齐、留白和阅读顺序。平面叠字写清版面位置。文字印在物件或场景上时，交代载体、透视、材质与光影。若用户要后期加字，只预留指定区域。",
  },
  character: {
    label: "角色设计",
    guidance: "先锁定角色身份、体态轮廓、五官发型、服装配饰和标志特征。需要设定图时写清正面、侧面、背面和特写的顺序与排布。同一角色的身高比例、穿着和细节贯穿各视图。成套设计页可逐张分配角色，并统一背景、视图排布与画风。",
  },
  product: {
    label: "商品展示",
    guidance: "区分商品外观与摄影布置。展示既有商品时，造型、颜色、材质、零件、包装和标识只用已提供的描述及实际可见的参考图。对未给出的构造保持概括，将补充细节用在陈列、机位、接触阴影、反光和道具位置上。组图按需要分配主图、结构视角、细节或实际使用场景。",
  },
  style: {
    label: "风格迁移",
    guidance: "分别说明主体来源与风格来源，并锁定主体身份、轮廓、结构、姿态和已有标识。点明需要迁移的色彩、光影、线条、纹理或构图及程度。遇到同时参考排版和文字的需求，单独交代要借用的布局与用户实际要显示的文案。",
  },
  composite: {
    label: "多图合成 / 试穿",
    guidance: "给已有参考逐张分配人物、服装、商品、配饰、场景或构图等职责。试穿时保持人物辨识特征和服装剪裁、颜色、质地及花纹。合成时明确各对象的相对尺度、遮挡、接触关系和光线，避免参考图的背景或外观特征相互串用。",
  },
  series: {
    label: "连贯组图",
    guidance: "先建立整组共同的主体设定、光色和视觉规则，再逐张说明画面差异。叙事组图按事件推进安排定场、关系、关键细节和收束。场景或商品组图按地点、使用状态或视角区分，每张有独立内容。",
  },
  storyboard: {
    label: "故事板",
    guidance: "先明确角色造型、服装、道具、场景、贯穿光色和叙事顺序。每张图锁定一个可画下来的瞬间，写清动作落到哪个部位、表情、景别、机位、视线方向和必要的空间承接。使用静态画面语言。",
  },
  slides: {
    label: "演示文稿组图",
    guidance: "建立共享的字体层级、色板、网格、边距和图示风格。每页聚焦一个主题，逐页交代原始标题、核心图像和图文位置。保留用户提供的数值、单位和标签，按内容变化调整页面重心。",
  },
  webpage: {
    label: "网页设计",
    guidance: "先交代页面类型、目标受众、语言、品牌或主体。按滚动阅读顺序组织导航、首屏、内容区、行动按钮及页脚等实际所需组件，逐模块说明图文、栅格、对齐与留白。风格参考只约束视觉与版式，主体参考约束页面主视觉和需要延续的对象。给定的导航、标题、按钮文案逐字保留。",
  },
  ecommerce: {
    label: "电商详情页",
    guidance: "以可验证的商品外观、结构、标识和用户给定卖点为准。按篇幅组织首屏、功能卖点、材质或工艺近景和必要的使用场景、规格。逐模块明确商品如何呈现、文字是否出现及摆放位置。整页保持同一 SKU、字体层级、配色和阅读节奏。规格、参数、价格、评价或背书只用用户给定事实。",
  },
} as const;

export type KlingImagePromptSkillId = keyof typeof KLING_PROMPT_SKILLS;

const KLING_IMAGE_MODE_GUIDANCE = {
  single: "以一幅独立图像为设计单位。三视图、四宫格或九宫格可设计在同一图内，写清格数、阅读顺序和各格一致性。单图模式的批量数量是独立生成张数。",
  series: "先说明跨图必须一致的要素，再按顺序描述各张独立图像的画面内容。数量由已设置的组图张数约束。只有数量设置为自动时，才按内容自然规划张数。",
  webpage: "整页是一张连续滚动的网页视觉稿，版心宽度和版块顺序按设计需要描述。风格与主体参考各最多一张。输出布局和画面文案说明，不写网页代码。",
  ecommerce: "设计一张连续的详情长图。短、中、长分别以约 2 至 5、6 至 10、11 至 18 个连续内容模块为节奏参考。按当前档位与已有真实素材安排模块。",
} as const;

export type KlingImagePromptMode = keyof typeof KLING_IMAGE_MODE_GUIDANCE;

const KLING_PROMPT_SKILLS_BY_MODE: Readonly<Record<KlingImagePromptMode, readonly KlingImagePromptSkillId[]>> = {
  single: ["image", "poster", "character", "product", "style", "composite"],
  series: ["series", "storyboard", "character", "product", "slides"],
  webpage: ["webpage"],
  ecommerce: ["ecommerce"],
};

export function klingImagePromptMode(values: Readonly<Record<string, unknown>>): KlingImagePromptMode {
  return moyuKlingLongSkill(values) ?? (values["result_type"] === "series" ? "series" : "single");
}

export function klingImagePromptSkills(mode: KlingImagePromptMode) {
  return KLING_PROMPT_SKILLS_BY_MODE[mode].map(value => ({ value, label: KLING_PROMPT_SKILLS[value].label }));
}

export function klingImagePromptGuidance(mode: KlingImagePromptMode, skill: KlingImagePromptSkillId): string {
  return `${KLING_IMAGE_MODE_GUIDANCE[mode]} ${KLING_PROMPT_SKILLS[skill].guidance}`;
}
