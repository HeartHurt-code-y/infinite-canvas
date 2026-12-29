import { Extension, type Editor } from "@tiptap/core";
import type { Node as EditorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { bindableOrdinalMentions, safePromptOrdinalTail } from "./promptOrdinalMentions";
import type { AutoLinkTags } from "./promptAutoLinkTags";
import { promptReferencePreview } from "./promptReferencePreview";
import type { PromptReferenceCandidate } from "./promptReferences";

export interface AutoLinkHint {
  readonly from: number;
  readonly to: number;
  readonly key: string;
  readonly candidate: PromptReferenceCandidate;
  readonly label: string;
  readonly replace: boolean;
}

const generic = /^(?:\d+|(?:图片|图像|视频|音频|文本|素材|image|video|audio|text|clip)\s*\d*)$/i;
const separators = /[-_·•|/\\\s,，、+()（）[\]【】]+/g;
const filenameExtension = /\.(?:png|jpe?g|webp|gif|bmp|svg|avif|mp4|mov|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg)$/i;
const stopWords = new Set("副本 备份 最终 最终版 终稿 定稿 初稿 未命名 新建 原图 大图 小图 缩略图 参考 参考图 设定 设定图 copy final draft version untitled photo pic 近景 中景 远景 特写 全景 大特写 俯视 仰视 平视 正面 侧面 背面 半身 全身 横版 竖版 高清 模糊 正片 背景 前景".split(" "));
const word = /[a-z0-9_]/i;
const fold = (value: string) => value.replace(/[Ａ-Ｚａ-ｚ０-９]/g, char => String.fromCharCode(char.charCodeAt(0) - 65248))
  .replace(/[A-Z]/g, char => char.toLowerCase());

function namePool(candidates: readonly PromptReferenceCandidate[]) {
  const pool = new Map<string, { tier: number; indexes: Set<number> }>();
  candidates.forEach((candidate, index) => {
    const original = fold(candidate.name.trim());
    const stem = original.replace(filenameExtension, "");
    for (const name of [stem, ...stem.split(separators), stem.replace(separators, "")]) {
      if (name.length < 2 || generic.test(name) || stopWords.has(name)) continue;
      const tier = name === original ? 0 : 1;
      const entry = pool.get(name);
      if (!entry || tier < entry.tier) pool.set(name, { tier, indexes: new Set([index]) });
      else if (tier === entry.tier) entry.indexes.add(index);
    }
  });
  return [...pool].flatMap(([name, { indexes }]) => indexes.size === 1
    ? [{ name, index: [...indexes][0]! }] : []);
}

function keywordPool(candidates: readonly PromptReferenceCandidate[], contentTags?: AutoLinkTags) {
  const names = namePool(candidates);
  if (!contentTags?.size) return names;
  const claimed = new Set(names.map(entry => entry.name));
  const tags = new Map<string, { name: string; index: number; confidence: number }>();
  candidates.forEach((candidate, index) => {
    for (const tag of contentTags.get(candidate.canvasNodeKey) ?? []) {
      const name = fold(tag.name);
      if (claimed.has(name) || generic.test(name)) continue;
      const previous = tags.get(name);
      if (!previous || previous.confidence < tag.confidence) tags.set(name, { name, index, confidence: tag.confidence });
    }
  });
  return [...names, ...tags.values()];
}

/** Editor coordinates come from textblocks; marks are transparent, atoms are boundaries. */
export function findAutoLinkHints(
  doc: EditorNode,
  candidates: readonly PromptReferenceCandidate[],
  aliases: readonly { readonly label: string }[],
  scope: { readonly caret: number } | { readonly from: number; readonly to: number },
  rejected: ReadonlySet<string>,
  contentTags?: AutoLinkTags,
): AutoLinkHint[] {
  const pool = keywordPool(candidates, contentTags);
  const hints: AutoLinkHint[] = [];
  doc.descendants((block, position) => {
    if (!block.isTextblock) return;
    const start = position + 1;
    const end = start + block.content.size;
    if ("caret" in scope ? scope.caret < start || scope.caret > end : scope.to < start || scope.from > end) return false;
    if (block.type.spec.code) return false;
    let text = "";
    block.forEach(node => { text += node.isText ? node.text : "\ufffc".repeat(node.nodeSize); });
    const normalized = fold(text);
    const ordinals = bindableOrdinalMentions(normalized, candidates).map(entry => ({
      from: entry.from, to: entry.to, index: entry.candidateIndex, replace: true,
    }));
    const names: typeof ordinals = [];
    for (const { name, index } of pool) {
      for (let from = normalized.indexOf(name); from !== -1; from = normalized.indexOf(name, from + 1)) {
        const to = from + name.length;
        if (/[＠@]/.test(normalized[from - 1] ?? "")) continue;
        if (word.test(name[0]!) && word.test(normalized[from - 1] ?? "") ||
            word.test(name.at(-1)!) && word.test(normalized[to] ?? "")) continue;
        if (!safePromptOrdinalTail(normalized, from, to)) continue;
        names.push({ from, to, index, replace: false });
      }
    }
    names.sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from);
    const longestNames: typeof names = [];
    const overlaps = (first: typeof names[number], second: typeof names[number]) =>
      first.from < second.to && second.from < first.to;
    for (const name of names) {
      if (!longestNames.some(hit => overlaps(name, hit))) longestNames.push(name);
    }
    const matches = [...ordinals, ...longestNames.filter(name => !ordinals.some(hit => overlaps(name, hit)))];
    matches.sort((a, b) => a.from - b.from);
    for (const match of matches) {
      if (/[＠@]/.test(text[match.from - 1] ?? "") || /[＠@]/.test(text[match.from] ?? "")) continue;
      const from = start + match.from, to = start + match.to;
      if ("caret" in scope ? to !== scope.caret : from < scope.from || to > scope.to) continue;
      const candidate = candidates[match.index]!;
      const next = block.childAfter(match.to + (text.slice(match.to).match(/^\s*/)?.[0].length ?? 0));
      if (next.node?.attrs["canvasNodeKey"] === candidate.canvasNodeKey) continue;
      const key = JSON.stringify([candidate.canvasNodeKey, text.slice(Math.max(0, match.from - 6), match.to)]);
      if (!rejected.has(key)) hints.push({ from, to, key, candidate, label: aliases[match.index]!.label, replace: match.replace });
    }
    return false;
  });
  return hints;
}

const hintPlugin = new PluginKey<readonly AutoLinkHint[]>("promptAutoLink");

export function autoLinkHelp(batch: boolean) {
  return batch ? "点击或按 Tab 插入 · Shift+Tab 插入全部" : "点击或按 Tab 插入";
}

function renderHint(hint: AutoLinkHint, index: number, count: number, doc: Document) {
  const ghost = doc.createElement("span");
  ghost.className = "prompt-autolink-ghost";
  ghost.dataset["autolinkIndex"] = String(index);
  ghost.dataset["tooltip"] = autoLinkHelp(count > 1);
  if (index === 0) ghost.dataset["active"] = "";
  ghost.contentEditable = "false";
  ghost.setAttribute("aria-hidden", "true");
  const chip = doc.createElement("span");
  chip.className = "prompt-autolink-ghost__chip";
  const preview = promptReferencePreview(hint.candidate);
  if (hint.candidate.kind === "audio") {
    const note = doc.createElement("span");
    note.className = "prompt-autolink-ghost__audio";
    note.textContent = "♪";
    chip.append(note);
  } else if (preview && hint.candidate.kind === "video") {
    const video = doc.createElement("video");
    video.src = preview;
    video.preload = "metadata";
    video.muted = true;
    video.playsInline = true;
    video.draggable = false;
    chip.append(video);
  } else if (preview && hint.candidate.kind === "image") {
    const img = doc.createElement("img");
    img.src = preview;
    img.alt = "";
    img.draggable = false;
    chip.append(img);
  } else {
    const icon = doc.createElement("span");
    icon.textContent = hint.candidate.kind === "video" ? "▷" : "▧";
    chip.append(icon);
  }
  chip.append(hint.label.replace(/([^\s\d])(\d+)$/, "$1 $2"));
  ghost.append(chip);
  return ghost;
}

export const PromptAutoLinkPreview = Extension.create({
  name: "promptAutoLink",
  addProseMirrorPlugins() {
    return [new Plugin({
      key: hintPlugin,
      state: {
        init: () => [],
        apply: (tr, previous: readonly AutoLinkHint[], oldState, state) =>
          tr.getMeta(hintPlugin) ?? (tr.docChanged || !oldState.selection.eq(state.selection) ? [] : previous),
      },
      props: {
        decorations(state) {
          const hints = hintPlugin.getState(state) ?? [];
          return DecorationSet.create(state.doc, hints.map((hint, index) =>
            Decoration.widget(hint.to, view => renderHint(hint, index, hints.length, view.dom.ownerDocument),
              { side: 1, ignoreSelection: true, stopEvent: () => true }),
          ));
        },
      },
    })];
  },
});

export function currentAutoLinkHints(editor: Editor) {
  return hintPlugin.getState(editor.state) ?? [];
}

export function setAutoLinkHints(editor: Editor, hints: readonly AutoLinkHint[]) {
  editor.view.dispatch(editor.state.tr.setMeta(hintPlugin, hints).setMeta("addToHistory", false));
}

export { hintPlugin as autoLinkHintKey };
