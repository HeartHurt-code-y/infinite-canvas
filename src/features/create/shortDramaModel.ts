import { videoModelCapabilities } from "../../lib/canvasModelCapabilities";
import { isSeedance25VideoModel } from "../../lib/modelCapabilities";
import { beatDuration } from "./shortDramaTiming";
import type { CreateModelOption } from "./useCreateSession";

export function shortDramaRestyleMode(model: CreateModelOption, changeRatio: boolean): "edit" | "reference" | undefined {
  if (!model.operations.includes("video_generation")) return undefined;
  const policy = videoModelCapabilities(model.adapterId ?? "", model.remoteModelId);
  if (!policy?.inputKinds.includes("video")) return undefined;
  if (!changeRatio && policy.modes.includes("edit")) return "edit";
  return policy.modes.includes("reference") ? "reference" : undefined;
}

export function shortDramaRestyleRole(model: CreateModelOption, mode: "edit" | "reference"): "base_video" | "reference_video" {
  // Seedance 2.5 reads edit intent from the task type. Its wire media role is always reference_video.
  return mode === "edit" && !isSeedance25VideoModel(model.remoteModelId) ? "base_video" : "reference_video";
}

export const dramaTabs = [
  { id: "import", label: "上传剧本" },
  { id: "write", label: "剧本创作" },
  { id: "restyle", label: "转绘" },
] as const;
export type DramaMode = (typeof dramaTabs)[number]["id"];

export const dramaRatios = ["21:9", "16:9", "4:3", "1:1", "3:4", "9:16"] as const;
export const dramaMarkets = ["中国", "日本", "韩国", "美国", "印度尼西亚", "巴西", "南非", "墨西哥", "马来西亚", "新加坡", "泰国", "越南", "英国", "西班牙", "阿根廷", "哥伦比亚", "葡萄牙", "阿拉伯语区"] as const;
export const dramaEpisodePresets = [1, 5, 10, 30, 60, 80, 100];
export const dramaSkills = ["剧本医生", "玄幻仙侠短剧创意", "都市恋爱短剧创意", "东方神话志怪短剧创意", "创意生成剧本", "末世规则短剧创意", "年代家庭短剧创意", "古装爱情短剧创意", "小说拆解", "拉片反解剧本", "都市男频短剧创意", "解说短剧编剧"] as const;
export const dramaTopics = {
  热门梗: ["时间循环", "规则怪谈", "无限流", "密室逃生", "末日求生", "荒野求生", "追凶破案", "旧案重查", "连环案件", "身份谜局", "失忆", "记忆篡改", "灵魂互换", "平行世界", "预知未来", "AI觉醒", "NPC觉醒", "全民游戏", "异能觉醒", "隐藏身份", "错认身份", "信息差", "反套路", "死亡倒计时", "封闭空间", "全员恶人"],
  故事背景: ["现代都市", "古代朝堂", "校园", "仙侠世界", "末世", "未来都市", "乡村", "民国"],
  人设标签: ["职场新人", "落魄豪门", "天才少年", "失忆旅人", "隐藏高手", "反派主角"],
  核心关系: ["双向暗恋", "先婚后爱", "破镜重圆", "相爱相杀", "师徒", "家族羁绊"],
  观感偏好: ["治愈", "高燃", "悬疑", "甜宠", "轻喜剧", "反转"],
  受众偏好: ["大众", "男频", "女频", "青少年", "合家欢"],
} as const;
export const dramaGenres = ["都市日常", "逆袭", "打脸虐渣", "豪门恩怨", "古装", "家庭伦理", "玄幻仙侠", "奇幻脑洞", "乡村", "狼人吸血鬼"] as const;
export const dramaDocuments = [
  ["setting", "故事设定"], ["outline", "分集大纲"], ["script", "剧本正文"],
  ["assets", "制作资产库"], ["shots", "分镜"], ["diagnosis", "剧本诊断报告"],
] as const;
export type DramaDocument = (typeof dramaDocuments)[number][0];
export type DramaDocuments = Partial<Record<DramaDocument, string>>;
export const productionAssetKinds = ["角色", "场景", "道具"] as const;
export type ProductionKind = (typeof productionAssetKinds)[number] | "镜头";

export interface ProductionDefinition {
  readonly id: string;
  readonly kind: ProductionKind;
  readonly name: string;
  readonly prompt: string;
  readonly episode?: number;
}

export interface DramaEpisode {
  number: number;
  name: string;
  text: string;
}

interface DramaEpisodeBlock extends DramaEpisode {
  start: number;
  contentStart: number;
  end: number;
}

const episodeNumberChars = "零一二三四五六七八九";

function readEpisodeNumber(value: string) {
  if (/^\d+$/.test(value)) return Number(value);
  if (value === "一百" || value === "百") return 100;
  const normalized = value.replaceAll("两", "二").replaceAll("〇", "零");
  if (!normalized.includes("十")) return episodeNumberChars.indexOf(normalized);
  const [tens, units] = normalized.split("十");
  const high = tens ? episodeNumberChars.indexOf(tens) : 1;
  const low = units ? episodeNumberChars.indexOf(units) : 0;
  return high < 0 || low < 0 ? NaN : high * 10 + low;
}

export function dramaEpisodeBlocks(script: string): DramaEpisodeBlock[] {
  const headings = Array.from(script.matchAll(
    /^[ \t]*(?:#{1,6}[ \t]+)?(?:\*\*)?第[ \t]*(\d+|[零〇一二两三四五六七八九十百]+)[ \t]*集(?:\*\*)?[ \t]*(?:[：:·—-][ \t]*)?([^\r\n]*)/gm,
  ), match => {
    const start = match.index ?? 0;
    return {
      number: readEpisodeNumber(match[1] ?? ""),
      name: (match[2] ?? "").trim().replace(/\*\*$/, ""),
      start,
      contentStart: start + match[0].length,
    };
  }).filter(item => Number.isSafeInteger(item.number) && item.number >= 1 && item.number <= 100);

  return headings.map((heading, index) => {
    const end = headings[index + 1]?.start ?? script.length;
    return { ...heading, end, text: script.slice(heading.contentStart, end).trim() };
  });
}

export function dramaEpisodes(script: string): DramaEpisode[] {
  const blocks = dramaEpisodeBlocks(script);
  if (!blocks.length) return script.trim() ? [{ number: 1, name: "", text: script.trim() }] : [];
  const episodes = new Map<number, DramaEpisode>();
  for (const { number, name, text } of blocks) {
    const previous = episodes.get(number);
    episodes.set(number, { number, name: name || previous?.name || "", text: [previous?.text, text].filter(Boolean).join("\n\n") });
  }
  return [...episodes.values()].sort((left, right) => left.number - right.number);
}

export function productionDefinitions(document: string, episode = 1): ProductionDefinition[] {
  const headers = [...document.matchAll(/^#{1,3}[ \t]+(角色|场景|道具|镜头)[ \t]*[：:][ \t]*(.+)$/gm)];
  const seen = new Set<string>();
  return headers.flatMap((match, index) => {
    const kind = match[1] as ProductionKind;
    const name = match[2]?.trim();
    if (!name) return [];
    const id = kind + ":" + (kind === "镜头" && episode > 1 ? `${episode}:` : "") + name;
    if (seen.has(id)) return [];
    seen.add(id);
    const start = (match.index ?? 0) + match[0].length;
    return [{ id, kind, name, prompt: document.slice(start, headers[index + 1]?.index ?? document.length).trim(), ...(kind === "镜头" ? { episode } : {}) }];
  });
}

const shotDurationPattern = /((?:时长|duration)[* \t]*[：:]?[* \t]*)(\d+(?:\.\d+)?)([ \t]*(?:秒|s\b))/i;

export function shotDuration(prompt: string): number | undefined {
  const seconds = Number(shotDurationPattern.exec(prompt)?.[2]);
  return beatDuration(prompt) ?? (Number.isFinite(seconds) && seconds > 0 ? seconds : undefined);
}

export function setShotDuration(prompt: string, seconds: number | undefined) {
  if (seconds === undefined) return prompt.replace(shotDurationPattern, "").replace(/^\s*\n/, "").trimStart();
  return shotDurationPattern.test(prompt)
    ? prompt.replace(shotDurationPattern, (_match, prefix, _duration, suffix) => `${prefix}${seconds}${suffix}`)
    : [`时长：${seconds}秒`, prompt].filter(Boolean).join("\n");
}

export function splitDramaOutput(text: string, target?: DramaDocument): DramaDocuments {
  if (target) return { [target]: text.trim().replace(/^#{1,2}[ \t]+(?:制作资产库|分镜|剧本诊断报告)[ \t]*\n/, "") };
  const sections = [...text.matchAll(/^#{1,2}[ \t]+(故事设定|分集大纲|剧本正文)[ \t]*[：:]?[ \t]*$/gm)];
  if (!sections.length) return { script: text.trim() };
  const documents: DramaDocuments = {};
  const labels = new Map<string, DramaDocument>(dramaDocuments.map(([key, label]) => [label, key]));
  sections.forEach((match, index) => {
    const key = labels.get(match[1] ?? "");
    const start = (match.index ?? 0) + match[0].length;
    const end = sections[index + 1]?.index ?? text.length;
    if (key) documents[key] = [documents[key], text.slice(start, end).trim()].filter(Boolean).join("\n\n");
  });
  return documents;
}
