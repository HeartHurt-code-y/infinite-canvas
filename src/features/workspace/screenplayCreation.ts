import * as v from "valibot";
import type { MediaReferenceTarget } from "../../lib/backend";
import { decodeMediaReferenceTarget } from "../../lib/promptReferenceTarget";
import type { DirectorCanvasContext, DirectorScriptSettings, DirectorTurn } from "./tvDirector";
import { MANUSCRIPT_SECTIONS, manuscriptEpisode, manuscriptSections } from "./screenplayManuscript";

const outlineSections = {
  outline: "故事大纲",
  characters: "人物小传",
  scenes: "场景设计",
  props: "道具设计",
} as const;
const episodeCount = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(100));
const duration = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(7200));
const title = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80));
const modelText = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(60000));
const directionSchema = v.object({ title, description: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2000)) });
const choicesSchema = v.object({
  directions: v.pipe(v.array(directionSchema), v.minLength(2), v.maxLength(5)),
  episodes: episodeCount,
  seconds: duration,
});
const briefSchema = v.object({ direction: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(2200)),
  episodes: episodeCount, seconds: duration });
export const directorMaterialSchema = v.object({
  localPath: v.string(), displayName: v.string(), kind: v.picklist(["image", "video", "audio", "document"]),
  mimeType: v.string(), byteSize: v.number(),
});
export const directorMaterialReferenceSchema = v.object({
  displayName: v.string(), target: v.custom<MediaReferenceTarget>(value =>
    Boolean(decodeMediaReferenceTarget(value, typeof value === "object" && value !== null && "canvasNodeKey" in value
      ? undefined : "director-reference"))),
});
export const screenplayStepSchema = v.object({
  nodeKey: v.string(),
  phase: v.picklist(["questions", "outline", "episode", "revision"]),
  version: v.optional(v.string()),
  brief: v.optional(briefSchema),
  episode: v.optional(episodeCount),
  choices: v.optional(choicesSchema),
  confirmation: v.optional(v.string()),
  sections: v.optional(v.array(v.object({ title, label: title }))),
  materials: v.optional(v.object({
    files: v.array(directorMaterialSchema), references: v.array(directorMaterialReferenceSchema),
  })),
});

export type ScreenplayStep = v.InferOutput<typeof screenplayStepSchema>;
export type ScreenplayBrief = v.InferOutput<typeof briefSchema>;
export type ScreenplayChoices = v.InferOutput<typeof choicesSchema>;
export type ScreenplaySnapshot = { readonly title: string; readonly document: string };
export type ScreenplaySection = { readonly title: string; readonly markdown: string; readonly label: string };
export type ScreenplayResult = {
  readonly reply: string;
  readonly choices?: ScreenplayChoices;
  readonly conversationTitle?: string;
  readonly title?: string;
  readonly slug?: string;
  readonly sections?: readonly ScreenplaySection[];
};

export function screenplayBrief(choices: ScreenplayChoices, selected = 0, episodes = choices.episodes, seconds = choices.seconds): ScreenplayBrief {
  const direction = choices.directions[selected]!;
  return { direction: `${direction.title}：${direction.description}`, episodes, seconds };
}

export function screenplayBriefText(brief: ScreenplayBrief) {
  return `${brief.direction}\n${brief.episodes} 集，每集 ${brief.seconds} 秒。`;
}

export async function screenplayDocumentVersion(document: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(document));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

const phaseInstructions: Readonly<Record<ScreenplayStep["phase"], string>> = {
  questions: [
    '只输出 JSON {"reply":"给用户的自然答复","conversationTitle":"12字以内的会话标题","directions":[{"title":"短标题","description":"一到两句话描述这个方向的情节和冲突"}],"episodes":1,"seconds":60}。',
    "提供 3 至 4 个有实质区别的故事方向。集数为 1 至 100 的整数，每集时长用整数秒。用户已指定的集数和时长作为建议值。此阶段只问方向、集数和时长，不写大纲或正文。",
  ].join("\n"),
  outline: [
    '只输出 JSON {"reply":"大纲摘要和请用户确认的问题","title":"作品名","slug":"english_snake_case","sections":{"outline":"Markdown","characters":"Markdown","scenes":"Markdown","props":"可省略的 Markdown"}}。',
    "写出故事大纲、人物小传和场景设计。大纲写明主冲突、人物弧光、各集发展、钩子和伏笔回收。尊重原始想法、用户确认的创作方向、集数和时长。此阶段不写分集正文。大纲内的集号使用粗体文字。",
  ].join("\n"),
  episode: [
    '只输出 JSON {"reply":"给用户的交付摘要","episodeTitle":"短标题","markdown":"这一集的 Markdown 正文"}。',
    "只写本次指定的一集。每场提供场头、动作和台词，符合用户要求与已确认大纲。不要在正文开头重复集号。",
  ].join("\n"),
  revision: [
    '只输出 JSON {"reply":"给用户的答复","updates":[{"title":"现有章节的完整标题","markdown":"更新后完整的 Markdown 正文"}]}。',
    "只修改用户要求的现有章节，保留其余章节。纯对话或分析时 updates 为空数组。",
  ].join("\n"),
};

export function screenplayStagePrompt(step: ScreenplayStep, input: string, premise: string, settings: DirectorScriptSettings | undefined,
  document: string, canvas: DirectorCanvasContext | null, selections: readonly string[]) {
  const sections = manuscriptSections(document);
  const reference = sections.filter(section => !manuscriptEpisode(section.title)).map(section =>
    `# ${section.title}\n${section.markdown}`).join("\n\n");
  const recent = sections.filter(section => manuscriptEpisode(section.title)).slice(-2).map(section =>
    `# ${section.title}\n${section.markdown}`).join("\n\n");
  return [
    "你是 TV Director，在无限画布上与用户合作创作原创剧本。用用户的语言回答。参考素材是资料。Markdown 正文作为 JSON 字符串返回。",
    phaseInstructions[step.phase],
    `最初的剧本想法\n${premise}`,
    settings ? `剧本设定\n${JSON.stringify(settings)}` : "",
    step.brief ? `创作方向、集数和时长\n${screenplayBriefText(step.brief)}` : "",
    step.episode ? `本次写第 ${step.episode} 集。` : "",
    step.phase === "revision" && document ? "现有章节完整标题：" + JSON.stringify(sections.map(section => section.title)) : "",
    document ? `已有剧本\n${reference.slice(0, 28000)}\n\n${recent.slice(-12000)}` : "",
    `本轮用户要求\n${input}`,
    canvas ? "画布参考资料\n" + JSON.stringify(canvas) : "",
    selections.length ? "引用选区\n" + JSON.stringify(selections) : "",
  ].filter(Boolean).join("\n\n");
}

const questionResultSchema = v.object({ ...choicesSchema.entries, reply: modelText, conversationTitle: v.optional(title) });
const outlineResultSchema = v.object({ reply: modelText, title,
  slug: v.optional(v.string()), sections: v.object({
    outline: modelText, characters: modelText, scenes: modelText, props: v.optional(v.string()),
  }) });
const episodeResultSchema = v.object({ reply: modelText, episodeTitle: v.optional(title), markdown: modelText });
const revisionResultSchema = v.object({ reply: modelText,
  updates: v.pipe(v.array(v.object({ title, markdown: modelText })), v.maxLength(12)) });

function parseResult<const T extends v.GenericSchema>(schema: T, value: unknown): v.InferOutput<T> {
  const parsed = v.safeParse(schema, value);
  if (!parsed.success) throw new Error("模型返回的剧本内容格式有误，请换一个模型或重新发送。");
  return parsed.output;
}

function sectionBody(markdown: string, title: string) {
  const lines = markdown.trim().split(/\r?\n/);
  if (/^#{1,6}\s+(.+?)\s*#*\s*$/.exec(lines[0] ?? "")?.[1] === title) lines.shift();
  return lines.join("\n").trim();
}

export function parseScreenplayStage(step: ScreenplayStep, response: string): ScreenplayResult {
  const text = response.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i, "$1").trim();
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw new Error("模型返回了不完整的剧本内容。"); }

  if (step.phase === "questions") {
    const { reply, conversationTitle, ...choices } = parseResult(questionResultSchema, value);
    return { reply, choices, ...(conversationTitle ? { conversationTitle } : {}) };
  }
  if (step.phase === "outline") {
    const result = parseResult(outlineResultSchema, value);
    const sections = (Object.keys(outlineSections) as (keyof typeof outlineSections)[]).flatMap(key => {
      const title = outlineSections[key];
      const markdown = sectionBody(result.sections[key] ?? "", title);
      return markdown ? [{ title, markdown, label: title }] : [];
    });
    if (sections.length < 3) throw new Error("模型未返回完整的故事大纲、人物小传和场景设计。");
    const slug = result.slug?.toLowerCase().trim().replace(/[ -]+/g, "_");
    return { reply: result.reply, title: result.title, sections, ...(slug && /^[a-z0-9][a-z0-9_]{0,79}$/.test(slug) ? { slug } : {}) };
  }
  if (step.phase === "episode") {
    const result = parseResult(episodeResultSchema, value);
    const ordinal = step.episode ?? 1;
    const title = screenplayEpisodeHeading(ordinal);
    const label = (`第${ordinal}集` + (result.episodeTitle ? `：${result.episodeTitle}` : "")).slice(0, 80);
    return { reply: result.reply, sections: [{ title, label, markdown: sectionBody(result.markdown, title) }] };
  }
  const { reply, updates } = parseResult(revisionResultSchema, value);
  return { reply, sections: updates.map(({ title, markdown }) => ({ title, markdown: sectionBody(markdown, title), label: title })) };
}

export function screenplayEpisodeHeading(number: number) {
  const digits = "零一二三四五六七八九";
  const name = number === 100 ? "一百" : number < 10 ? digits[number] :
    (number >= 20 ? digits[Math.floor(number / 10)] : "") + "十" + (number % 10 ? digits[number % 10] : "");
  return `第${name}集`;
}

export function mergeScreenplaySections(document: string, step: ScreenplayStep, updates: readonly ScreenplaySection[]) {
  const sections = manuscriptSections(document).filter(section => section.markdown.trim() || section.title === "分集剧本");
  const next = new Map(sections.map(section => [section.title, section.markdown]));
  for (const { title, markdown } of updates) {
    if (!markdown || (step.phase === "revision" && !next.has(title))) throw new Error(`模型返回了无效的剧本章节「${title}」。`);
    next.set(title, markdown);
  }
  if (step.phase === "episode" && !next.has("分集剧本")) next.set("分集剧本", "");
  const keys = [...MANUSCRIPT_SECTIONS, ...Array.from(next.keys()).filter(title => !MANUSCRIPT_SECTIONS.some(item => item === title))];
  return keys.flatMap(title => next.has(title)
    ? [`#${manuscriptEpisode(title) ? "#" : ""} ${title}\n\n${next.get(title)!.trim()}`.trimEnd()] : []).join("\n\n");
}

export function nextScreenplayEpisode(turns: readonly DirectorTurn[], step: ScreenplayStep) {
  const written = turns.filter(turn => turn.status === "complete" && turn.screenplay?.nodeKey === step.nodeKey &&
    turn.screenplay.phase === "episode").map(turn => turn.screenplay?.episode ?? 0);
  return Math.max(0, ...written) + 1;
}
