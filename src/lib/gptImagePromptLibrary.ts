import templateMarkdown from "../../shared/gpt-image-prompt-library/templates.md" with { type: "text" };
import { frontendAssetPaths } from "./frontendAssets";

interface LibraryLabel {
  readonly zh: string;
  readonly en: string;
}

export interface ImagePromptTemplate {
  readonly id: string;
  readonly anchor: string;
  readonly title: LibraryLabel;
  readonly description: LibraryLabel;
  readonly category: string;
  readonly styles: readonly string[];
  readonly scenes: readonly string[];
  readonly tags: readonly string[];
  readonly useWhen: LibraryLabel;
  readonly guidance: { readonly zh: readonly string[]; readonly en: readonly string[] };
  readonly pitfalls: { readonly zh: readonly string[]; readonly en: readonly string[] };
  readonly exampleCases: readonly number[];
}

export interface ImagePromptCase {
  readonly id: number;
  readonly title: string;
  readonly prompt: string;
  readonly category: string;
  readonly styles: readonly string[];
  readonly scenes: readonly string[];
  readonly githubUrl: string;
}

interface LibraryTag { readonly value: string; readonly title: LibraryLabel; readonly keywords?: readonly string[] }
interface ImagePromptLibrary {
  readonly templates: readonly ImagePromptTemplate[];
  readonly cases: readonly ImagePromptCase[];
  readonly tags: readonly LibraryTag[];
}

async function bundledJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`读取内置提示词资料失败（${response.status}）`);
  return response.json() as Promise<T>;
}

let pending: Promise<ImagePromptLibrary> | undefined;
export function loadImagePromptLibrary(): Promise<ImagePromptLibrary> {
  return pending ??= Promise.all([
    bundledJson<{ cases: readonly ImagePromptCase[] }>(`${frontendAssetPaths.promptLibrary}cases.json`),
    bundledJson<{ templates: readonly ImagePromptTemplate[]; categories: readonly LibraryTag[]; styles: readonly LibraryTag[]; scenes: readonly LibraryTag[] }>(`${frontendAssetPaths.promptLibrary}style-library.json`),
  ]).then(([gallery, styles]) => ({ ...gallery, templates: styles.templates, tags: [...styles.categories, ...styles.styles, ...styles.scenes] }))
    .catch((error: unknown) => { pending = undefined; throw error; });
}

const categories: Readonly<Record<string, RegExp>> = {
  "ui-screenshot-system": /界面|截图|仪表盘|dashboard|screenshot|wireframe|\bui\b/i,
  "infographic-engine": /信息图|流程图|图谱|图解|科普|时间线|infographic|diagram|timeline|map/i,
  "scientific-scale-diagram": /尺度|微观.{0,8}宏观|scale diagram/i,
  "poster-layout-system": /海报|招贴|大字报|主视觉|poster|flyer/i,
  "sports-campaign-poster": /运动服|运动鞋|体育海报|球星|sports campaign/i,
  "conceptual-typography-poster": /字体海报|概念字体|字体设计|typographic poster/i,
  "ink-double-exposure-poster": /双重曝光|double exposure/i,
  "nature-science-poster": /自然科普|生物科普|博物图鉴|nature science/i,
  "product-commerce-visual": /商品|电商|详情页|产品图|产品照|瓶身|静物广告|product (photo|shot)|packshot|ecommerce/i,
  "personalized-beauty-report": /美妆报告|妆容分析|美容报告|beauty report/i,
  "brand-identity-package": /品牌识别|品牌标识|品牌系统|标志设计|logo|brand identity/i,
  "brand-touchpoint-board": /品牌触点|品牌展板|brand touchpoint/i,
  "architecture-space": /建筑|室内|空间设计|建筑剖面|architecture|interior/i,
  "realistic-photography": /写实|摄影|相机|人像照片|photograph|35 ?mm/i,
  "street-accident-moment": /街头意外|事故抓拍|street accident/i,
  "illustration-art-style": /插画|水彩|油画|插图|绘本|illustrat|watercolor/i,
  "character-design-sheet": /角色设定|三视图|人物设定|character (design|sheet|turnaround)/i,
  "3d-collectible-toy": /手办|盲盒|玩具|collectible|figurine/i,
  "scene-storytelling": /叙事|分镜|场景设计|电影静帧|storyboard|cinematic still/i,
  "history-classical-themes": /古风|历史|古代|classical|historical/i,
  "document-publishing": /文档|出版|报告排版|杂志|报纸|magazine|publication|newspaper/i,
  "concept-product-breakdown": /拆解|爆炸图|研发|exploded view|product breakdown/i,
};

function terms(text: string): Set<string> {
  const tokens = text.toLowerCase().match(/[a-z0-9]{2,}|\p{Script=Han}+/gu) ?? [];
  return new Set(tokens.flatMap(token => /^\p{Script=Han}/u.test(token)
    ? Array.from({ length: Math.max(0, token.length - 1) }, (_, index) => token.slice(index, index + 2))
    : [token]));
}

function matchCount(query: ReadonlySet<string>, text: string): number {
  let count = 0;
  for (const term of terms(text)) if (query.has(term)) count++;
  return count;
}

export function chooseImagePromptTemplate(library: ImagePromptLibrary, brief: string): ImagePromptTemplate | undefined {
  const query = terms(brief);
  const ranked = library.templates.map(template => {
    const names = [template.title.zh, template.title.en, template.tags.join(" ")].join(" ");
    const descriptions = [template.description.zh, template.description.en, template.useWhen.zh, template.useWhen.en].join(" ");
    const score = (categories[template.id]?.test(brief) ? 16 : 0) + 3 * matchCount(query, names) + matchCount(query, descriptions);
    return { template, score };
  }).sort((a, b) => b.score - a.score);
  return ranked[0] && ranked[0].score >= 2 ? ranked[0].template : undefined;
}

export function findImagePromptCases(library: ImagePromptLibrary, brief: string, template?: ImagePromptTemplate): ImagePromptCase[] {
  const query = terms(brief);
  return library.cases.map(item => {
    const classification = [item.category, ...item.styles, ...item.scenes];
    const labels = library.tags.filter(tag => classification.includes(tag.value))
      .flatMap(tag => [tag.title.zh, tag.title.en, ...(tag.keywords ?? [])]);
    const score = (template?.category === item.category ? 5 : 0) + (template?.exampleCases.includes(item.id) ? 7 : 0)
      + 5 * matchCount(query, item.title) + 2 * matchCount(query, [...classification, ...labels].join(" "))
      + Math.min(5, matchCount(query, item.prompt));
    return { item, score };
  }).filter(result => result.score > 0).sort((a, b) => b.score - a.score).map(result => result.item);
}

export function imagePromptTemplateContext(template: ImagePromptTemplate) {
  const section = templateMarkdown.split(/<a name="[^"]+"><\/a>/u);
  const index = [...templateMarkdown.matchAll(/<a name="([^"]+)"><\/a>/gu)].findIndex(match => match[1] === template.anchor);
  return {
    name: template.title.zh, purpose: template.useWhen.zh,
    guidance: template.guidance.zh, pitfalls: template.pitfalls.zh,
    examplesAndPatterns: index < 0 ? "" : section[index + 1]?.trim(),
  };
}
