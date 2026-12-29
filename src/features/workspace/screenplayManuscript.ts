import type { ScreenplayNodeData } from "./workspaceModel";

export const MANUSCRIPT_WIDTH = 640;
export const MANUSCRIPT_HEIGHT = 350;

export const MANUSCRIPT_SECTIONS = ["故事大纲", "人物小传", "场景设计", "道具设计", "分集剧本"] as const;

export function screenplayManuscript(node: ScreenplayNodeData) {
  const { currentDocument, manuscriptCreatedAt, scriptGenerator } = node.config;
  return manuscriptCreatedAt !== undefined ||
    (node.key.startsWith("tv-director-") && !!currentDocument.trim() && !scriptGenerator?.shots.length);
}

export function manuscriptTitle(node: ScreenplayNodeData) {
  return node.name?.trim() || node.config.currentDocument.match(/^#{1,6}\s+(.+)$/m)?.[1] || "剧本";
}

export function manuscriptSections(markdown: string) {
  const sections: { title: string; lines: string[] }[] = [];
  let fence: string | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    const heading = !fence && /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line)?.[1];
    if (marker && !fence) fence = marker;
    else if (marker && fence && marker.startsWith(fence) && line.trim() === marker) fence = undefined;
    if (heading && (MANUSCRIPT_SECTIONS.some(title => title === heading) || isManuscriptEpisode(heading))) {
      sections.push({ title: heading, lines: [] });
    } else {
      if (!sections.length) sections.push({ title: "故事大纲", lines: [] });
      sections.at(-1)?.lines.push(line);
    }
  }
  return sections.map(section => ({ title: section.title, markdown: section.lines.join("\n") }));
}

export function isManuscriptEpisode(title: string) {
  return /^第\s*[\d零〇一二三四五六七八九十百两]+\s*集(?:$|[\s：:·—（(-])/.test(title);
}

export function manuscriptEpisode(title: string) {
  if (!isManuscriptEpisode(title)) return 0;
  const ordinal = /^第\s*(\S+?)\s*集/.exec(title)?.[1] ?? "";
  if (/^\d+$/.test(ordinal)) return Number(ordinal);
  if (ordinal.includes("百")) return 100;
  const digits = "零一二三四五六七八九";
  const digit = (value: string) => value === "两" ? 2 : Math.max(0, digits.indexOf(value || "零"));
  const [tens = "", units] = ordinal.split("十");
  return units === undefined ? digit(tens) : (digit(tens) || 1) * 10 + digit(units);
}

const manuscriptResources: Readonly<Record<string, string>> = {
  "故事大纲": "skeleton.md",
  "人物小传": "data/characters.md",
  "场景设计": "data/locations.md",
  "道具设计": "data/props.md",
};

export function manuscriptArchive(node: ScreenplayNodeData) {
  const requestedSlug = node.config.manuscriptSlug ?? manuscriptTitle(node).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const slug = /^[a-z0-9][a-z0-9_]{0,79}$/.test(requestedSlug) ? requestedSlug : "screenplay";
  const entries = Object.create(null) as Record<string, string>;
  let episode = 0;
  for (const { title, markdown } of manuscriptSections(node.config.currentDocument)) {
    if (!markdown.trim()) continue;
    const ordinal = manuscriptEpisode(title);
    if (ordinal) episode = Math.max(episode, ordinal);
    const path = manuscriptResources[title] ?? `data/scripts/EP${String(ordinal || ++episode).padStart(3, "0")}.md`;
    const name = "script/" + slug + "/" + path;
    entries[name] = (entries[name] ?? "") + `# ${title}\n\n${markdown.trim()}\n`;
  }
  return entries;
}

export type ManuscriptAction = {
  readonly nodeKey: string;
  readonly instruction: string;
  readonly selection?: string;
};

export type ManuscriptRewrite = {
  readonly replacement: string;
  readonly impact: string;
  readonly related: readonly { readonly original: string; readonly replacement: string }[];
};

export function parseManuscriptRewrite(text: string): ManuscriptRewrite {
  const raw = text.trim().replace(/^```(?:json)?\s*\n([\s\S]*?)\n?```$/i, "$1");
  let result: unknown;
  try {
    result = JSON.parse(raw);
  } catch {
    throw new Error("模型返回的剧本改写格式有误。");
  }
  if (!result || typeof result !== "object" || !("replacement" in result) ||
      typeof result.replacement !== "string" || !result.replacement.trim()) {
    throw new Error("模型未返回可用的剧本改写。");
  }
  const related = "related" in result && Array.isArray(result.related) ? result.related : [];
  return {
    replacement: result.replacement,
    impact: "impact" in result && typeof result.impact === "string" ? result.impact : "",
    related: related.filter((item): item is ManuscriptRewrite["related"][number] =>
      !!item && typeof item.original === "string" && !!item.original.trim() && typeof item.replacement === "string",
    ).slice(0, 12),
  };
}
