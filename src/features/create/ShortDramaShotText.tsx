import { Editor, Node, type JSONContent } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useRef, useState } from "react";
import type { CreateReference } from "./useCreateSession";

const mentionType = "shotAsset";
const marker = /@\[([\w-]{1,48})\]/g;
export const shotAssetMarker = (id: string) => `@[${id}]`;
export const shotAssetIds = (text: string) => [...new Set([...text.matchAll(marker)].map(match => match[1]!))];

export function compileShotMentions(text: string, numberOf: (id: string) => number | undefined) {
  return text.replace(marker, (_full, id: string) => {
    const number = numberOf(id);
    if (!number) throw new Error("正文里有无法读取的资产引用，请删除该引用后重新插入。");
    return `@图片${number}`;
  });
}

const ShotAsset = Node.create({
  name: mentionType,
  inline: true,
  group: "inline",
  atom: true,
  addAttributes: () => ({ id: { default: null }, label: { default: "" } }),
  parseHTML: () => [{ tag: "span[data-shot-asset]", getAttrs: element => ({
    id: element.getAttribute("data-shot-asset"),
    label: element.textContent?.replace(/^@/, "") ?? "",
  }) }],
  renderHTML: ({ node }) => ["span", {
    "data-shot-asset": String(node.attrs["id"]), class: "drama-inline-asset", contenteditable: "false",
    "data-tooltip": String(node.attrs["label"] || "素材缺失"),
  }, `@${node.attrs["label"] || "素材缺失"}`],
  renderText: ({ node }) => `@${node.attrs["label"] || "素材缺失"}`,
});

function shotDocument(value: string, references: Readonly<Record<string, CreateReference>>): JSONContent {
  return { type: "doc", content: value.split("\n").map(line => {
    const content: JSONContent[] = [];
    let offset = 0;
    for (const entry of line.matchAll(marker)) {
      if (entry.index > offset) content.push({ type: "text", text: line.slice(offset, entry.index) });
      const id = entry[1]!;
      content.push({ type: mentionType, attrs: { id, label: references[id]?.name ?? "素材缺失" } });
      offset = entry.index + entry[0].length;
    }
    if (offset < line.length) content.push({ type: "text", text: line.slice(offset) });
    return { type: "paragraph", content };
  }) };
}

function readShotDocument(editor: Editor) {
  return editor.state.doc.textBetween(0, editor.state.doc.content.size, "\n",
    node => node.type.name === mentionType ? shotAssetMarker(String(node.attrs["id"])) : (node.type.name === "hardBreak" ? "\n" : ""));
}

export function ShortDramaShotText({ value, references, candidates, disabled, onChange, onCommit, onBind }: {
  value: string;
  references: Readonly<Record<string, CreateReference>>;
  candidates: readonly CreateReference[];
  disabled: boolean;
  onChange: (text: string) => void;
  onCommit: (initial: string, edited: string) => void;
  onBind: (reference: CreateReference) => string | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const instance = useRef<Editor | null>(null);
  const before = useRef<string | undefined>(undefined);
  const current = useRef({ value, references, onChange, onCommit });
  const [menu, setMenu] = useState<{ from: number; to: number; query: string }>();
  const options = menu ? candidates.filter(reference => reference.name.toLowerCase().includes(menu.query.toLowerCase())).slice(0, 12) : [];

  useEffect(() => { current.current = { value, references, onChange, onCommit }; }, [value, references, onChange, onCommit]);
  useEffect(() => {
    if (!host.current) return;
    function inspect(editor: Editor) {
      const { $from, from, empty } = editor.state.selection;
      const prefix = $from.parent.textBetween(0, $from.parentOffset, "", "\uFFFC");
      const match = /[@＠]([^\s@＠\uFFFC]{0,35})$/u.exec(prefix);
      setMenu(empty && match ? { from: from - match[0].length, to: from, query: match[1] ?? "" } : undefined);
    }
    const editor = new Editor({
      element: host.current,
      extensions: [StarterKit.configure({ heading: false, codeBlock: false, horizontalRule: false,
        blockquote: false, bulletList: false, orderedList: false, listItem: false }), ShotAsset],
      content: shotDocument(current.current.value, current.current.references),
      editorProps: { attributes: { role: "textbox", "aria-label": "分镜描述", "aria-multiline": "true" } },
      onFocus: ({ editor }) => { before.current = readShotDocument(editor); },
      onBlur: ({ editor }) => {
        if (before.current !== undefined) current.current.onCommit(before.current, readShotDocument(editor));
        before.current = undefined;
      },
      onSelectionUpdate: ({ editor }) => inspect(editor),
      onUpdate: ({ editor }) => { current.current.onChange(readShotDocument(editor)); inspect(editor); },
    });
    instance.current = editor;
    return () => { instance.current = null; editor.destroy(); };
  }, []);

  useEffect(() => {
    const editor = instance.current;
    if (!editor) return;
    if (editor.isEditable === disabled) editor.setEditable(!disabled, false);
    if (!editor.isFocused && value !== readShotDocument(editor)) editor.commands.setContent(shotDocument(value, references), { emitUpdate: false });
  }, [value, references, disabled]);

  return <div className="drama-shot-text" onKeyDown={event => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || !menu) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setMenu(undefined); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(".drama-shot-mention-menu button")];
      if (!buttons.length) return;
      event.preventDefault();
      const delta = event.key === "ArrowDown" ? 1 : -1;
      const active = buttons.indexOf(document.activeElement as HTMLButtonElement);
      buttons[active < 0 ? (delta > 0 ? 0 : buttons.length - 1) : (active + delta + buttons.length) % buttons.length]?.focus();
    }
  }}>
    <div ref={host} className="drama-shot-text__host" />
    {!disabled && menu ? <div className="drama-shot-mention-menu" role="group" aria-label="选择正文资产">
      {options.length ? options.map(reference => <button type="button" key={JSON.stringify([reference.kind, reference.path, reference.assetId, reference.providerConnectionId])}
        onMouseDown={event => event.preventDefault()} onClick={() => {
          const id = onBind(reference);
          if (id) {
            instance.current?.chain().focus().insertContentAt({ from: menu.from, to: menu.to }, [
              { type: mentionType, attrs: { id, label: reference.name } }, { type: "text", text: " " },
            ]).run();
            setMenu(undefined);
          }
        }}>{reference.name}</button>) : <span>找不到匹配的图片资产</span>}
    </div> : null}
  </div>;
}
