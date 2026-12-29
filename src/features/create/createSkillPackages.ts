import { appDataDir, join } from "@tauri-apps/api/path";
import { mkdir, readFile, remove, writeFile } from "@tauri-apps/plugin-fs";
import * as v from "valibot";
import { inferMediaKindFromName } from "../../lib/backend";
import { invokeDesktop, invokeDesktopVoid } from "../../lib/ipc";
import { agentSkillInstructionLimit, isLibTvSkillId, type CustomAgentSkill } from "./createAgentModel";
import type { CreateReference } from "./useCreateSession";

const importedPackage = v.object({ packageId: v.pipe(v.string(), v.uuid()), fileName: v.string(), definition: v.string() });
const packageContents = v.object({
  root: v.string(),
  files: v.array(v.object({ path: v.string(), size: v.number() })),
});
type SkillPackageSource = { kind: "file"; path: string } | { kind: "download"; url: string };
type SkillFile = v.InferOutput<typeof packageContents>["files"][number];
type SkillResource = SkillFile & { readonly displayPath: string };

export function importCreateSkillPackage(source: SkillPackageSource) {
  return invokeDesktop("import_create_skill_package", importedPackage, { source });
}

export async function importBundledCreateSkillPackage(bytes: Uint8Array) {
  const directory = await appDataDir();
  await mkdir(directory, { recursive: true });
  const path = await join(directory, `skill-import-${crypto.randomUUID()}.zip`);
  try {
    await writeFile(path, bytes);
    return await importCreateSkillPackage({ kind: "file", path });
  } finally {
    await remove(path).catch(() => undefined);
  }
}

export function discardCreateSkillImport(packageId: string) {
  return invokeDesktopVoid("discard_create_skill_import", { packageId });
}

export function readCreateSkillPackage(packageId: string) {
  return invokeDesktop("read_create_skill_package", packageContents, { packageId });
}

export function skillPackageDisplayPath(skillId: string, path: string) {
  if (!isLibTvSkillId(skillId)) return path;
  const prefix = "__libtv_";
  return path.split("/").map(part => {
    if (!part.startsWith(prefix)) return part;
    try { return decodeURIComponent(part.slice(prefix.length)); } catch { return part; }
  }).join("/");
}

function frontmatterValue(header: string, key: "name" | "description") {
  const lines = header.split("\n");
  const first = lines.findIndex(line => line.startsWith(`${key}:`));
  if (first < 0) return "";
  const value = lines[first]!.slice(key.length + 1).trim();
  if (/^[>|][+-]?$/.test(value)) {
    const continuation: string[] = [];
    for (const line of lines.slice(first + 1)) {
      if (line && !/^\s/.test(line)) break;
      continuation.push(line.trim());
    }
    return continuation.join(value.startsWith("|") ? "\n" : " ").trim();
  }
  return value.replace(/^(['"])(.*?)\1$/, "$2");
}

export function importedSkillDraft(data: v.InferOutput<typeof importedPackage>): CustomAgentSkill {
  const text = data.definition.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").trim();
  const frontmatter = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(text);
  const header = frontmatter?.[1] ?? "";
  let fileName = data.fileName;
  try { fileName = decodeURIComponent(fileName); } catch { /* Use the source name already provided. */ }
  const defaultName = fileName.replace(/\.[^.]+$/, "");
  const name = (frontmatterValue(header, "name") || defaultName)
    .replace(/[^\p{Script=Han}A-Za-z0-9-]+/gu, "-").replace(/^-+|-+$/g, "");
  const instructions = text.slice(frontmatter?.[0].length ?? 0).trim();
  const draft = { id: crypto.randomUUID(), packageId: data.packageId, name: name.slice(0, 30),
    description: frontmatterValue(header, "description").slice(0, 500), instructions, enabled: true };
  const limit = agentSkillInstructionLimit(draft);
  if (!instructions || instructions.length > limit) throw new Error(`技能内容须为 1 至 ${limit} 字。`);
  return draft;
}

const TEXT_BUDGET = 64 * 1024;
const REFERENCED_TEXT_LIMIT = 512 * 1024;
const TEXT_FILE_LIMIT = 64;

function packageMediaKind(path: string) {
  const kind = inferMediaKindFromName(path);
  return kind === "image" || kind === "audio" || kind === "video" ? kind : null;
}

function referencedFiles(files: readonly SkillResource[], context: string) {
  const corpus = context.toLowerCase().replaceAll("\\", "/").replaceAll("%20", " ");
  const names = new Map<string, number>();
  for (const { displayPath } of files) {
    const name = displayPath.split("/").at(-1)!.toLowerCase();
    names.set(name, (names.get(name) ?? 0) + 1);
  }
  return new Set(files.filter(({ displayPath }) => {
    const normalized = displayPath.toLowerCase();
    const name = normalized.split("/").at(-1)!;
    return corpus.includes(normalized) || names.get(name) === 1 && corpus.includes(name);
  }).map(file => file.path));
}

async function readPackageText(root: string, file: SkillFile) {
  const path = await join(root, ...file.path.split("/"));
  const bytes = await readFile(path);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return ""; }
  return /[\u0000-\u0008\u000E-\u001F]/.test(text) ? "" : text.trim();
}

export async function loadAgentSkillResources(packageId: string, input: string, instructions: string, skillId: string) {
  const { files, root } = await readCreateSkillPackage(packageId);
  const includePackageMarkdown = isLibTvSkillId(skillId);
  const resources = files.filter(file => /^(references|assets)\//i.test(file.path)
    || includePackageMarkdown && /\.md$/i.test(file.path) && !/^skill\.md$/i.test(file.path))
    .map(file => ({ ...file, displayPath: skillPackageDisplayPath(skillId, file.path) }));
  const named = referencedFiles(resources, `${input}\n${instructions}`);
  const candidates = resources.filter(file => !packageMediaKind(file.path));
  candidates.sort((left, right) => Number(named.has(right.path)) - Number(named.has(left.path)));
  const selected: SkillResource[] = [];
  const namedBytes = candidates.reduce((size, file) => size + (named.has(file.path) ? file.size : 0), 0);
  let remaining = Math.max(TEXT_BUDGET, Math.min(namedBytes, REFERENCED_TEXT_LIMIT));
  for (const file of candidates) {
    if (file.size === 0 || file.size > remaining || selected.length >= TEXT_FILE_LIMIT) continue;
    selected.push(file);
    remaining -= file.size;
  }
  const textFiles = await Promise.all(selected.map(async file => ({ file, text: await readPackageText(root, file) })));
  const loaded = textFiles.filter(file => file.text.length > 0);
  const paths = new Set(loaded.map(({ file }) => file.path));
  const mentioned = referencedFiles(resources, [input, instructions, ...loaded.map(file => file.text)].join("\n"));

  const media = await Promise.all(resources.flatMap(file => {
    const mediaType = packageMediaKind(file.path);
    if (!mediaType || !mentioned.has(file.path)) return [];
    paths.add(file.path);
    return [join(root, ...file.path.split("/")).then((path): CreateReference =>
      ({ kind: "local_file", mediaType, path, name: file.displayPath }))];
  }));
  const unavailable = resources.filter(file => mentioned.has(file.path) && !paths.has(file.path));
  for (const file of unavailable) {
    // An explicitly referenced file should never silently disappear in the provider request.
    if (named.has(file.path)) throw new Error(`技能资源「${file.displayPath}」超出文本读取额度或格式无法读取。`);
  }
  const context = [
    ...loaded.map(({ file, text }) => JSON.stringify({ path: file.displayPath, text })),
    ...media.map(file => JSON.stringify({ path: file.name, media: file.mediaType })),
  ];
  return { media, files: [...paths].map(path => skillPackageDisplayPath(skillId, path)), context: context.length ? `【本地技能资源】\n${context.join("\n")}` : "" };
}
