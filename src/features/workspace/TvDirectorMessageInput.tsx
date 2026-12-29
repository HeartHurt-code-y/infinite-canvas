import { Editor, Node, type JSONContent } from "@tiptap/core";
import { Placeholder } from "@tiptap/extensions";
import { Plugin } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { useLayoutEffect, useRef, type Ref } from "react";
import { DIRECTOR_MESSAGE_LIMIT, directorMessageText, directorReferenceLabel, type DirectorInlineReference, type DirectorMessage } from "./directorDraft";

const referenceName = "directorReference";
const placeholder = "开始创作，或用 @ 引用工作流、节点、模型和素材";

const referenceNode = Node.create({
  name: referenceName, group: "inline", inline: true, atom: true, selectable: true,
  addAttributes() { return { reference: { default: null, rendered: false } }; },
  renderHTML({ node }) {
    const reference = node.attrs["reference"] as DirectorInlineReference;
    if (reference.kind === "script-settings") {
      return ["span", { class: "tv-director__inline-settings", contenteditable: "false" },
        ["button", { type: "button", "aria-label": "剧本设定器", "data-edit-script-settings": "" }, reference.label]];
    }
    const label = `@${directorReferenceLabel(reference)}`;
    const context = reference.kind === "attachment" ? reference.attachment.contextLabel : undefined;
    return ["span", { class: "tv-director__inline-reference", "data-tooltip": context ? `${label} · ${context}` : label,
      "data-reference-kind": reference.kind, contenteditable: "false" }, label];
  },
  renderText({ node }) {
    const reference = node.attrs["reference"] as DirectorInlineReference;
    return reference.kind === "script-settings" ? reference.label : `@${directorReferenceLabel(reference)}`;
  },
});

const extensions = [StarterKit.configure({
  heading: false, blockquote: false, bulletList: false, orderedList: false, listItem: false, codeBlock: false,
  horizontalRule: false, bold: false, italic: false, strike: false, code: false, link: false, underline: false,
}), referenceNode];

function toDocument(message: DirectorMessage): JSONContent {
  const blocks: JSONContent[] = [];
  let content: JSONContent[] = [];
  for (const part of message) {
    if (typeof part !== "string") {
      content.push({ type: referenceName, attrs: { reference: part } });
      continue;
    }
    part.replace(/\r\n?/g, "\n").split("\n").forEach((line, index) => {
      if (index) { blocks.push({ type: "paragraph", content }); content = []; }
      if (line) content.push({ type: "text", text: line });
    });
  }
  blocks.push({ type: "paragraph", content });
  return { type: "doc", content: blocks };
}

function fromDocument(editor: Editor): DirectorMessage {
  const message: (string | DirectorInlineReference)[] = [];
  function append(text: string) {
    const last = message.at(-1);
    if (typeof last === "string") message[message.length - 1] = last + text;
    else if (text) message.push(text);
  }
  editor.state.doc.forEach((block, _, index) => {
    if (index) append("\n");
    block.forEach(node => {
      if (node.type.name === referenceName) message.push(node.attrs["reference"] as DirectorInlineReference);
      else append(node.type.name === "hardBreak" ? "\n" : node.textContent);
    });
  });
  return message;
}

export interface DirectorMention {
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

function currentMention(editor: Editor): DirectorMention | null {
  if (editor.view.composing || !editor.state.selection.empty) return null;
  const { $head, head } = editor.state.selection;
  const prefix = $head.parent.textBetween(0, $head.parentOffset, "", "\ufffc");
  const start = Math.max(prefix.lastIndexOf("@"), prefix.lastIndexOf("＠"));
  const query = prefix.slice(start + 1);
  if (start < 0 || query.length > 80 || /[\r\n\ufffc]/u.test(query) || /[A-Za-z0-9_.+-]/u.test(prefix[start - 1] ?? "")) return null;
  return { start: head - (prefix.length - start), end: head, query };
}

export interface DirectorMessageEditor {
  focus: (options?: FocusOptions) => void;
  contains: (target: EventTarget | null) => boolean;
  insertReference: (mention: DirectorMention, reference: DirectorInlineReference) => boolean;
}

export function TvDirectorMessageInput(props: {
  readonly value: DirectorMessage;
  readonly editorRef: Ref<DirectorMessageEditor>;
  readonly listId?: string | undefined;
  readonly optionId?: string | undefined;
  readonly hintId?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly onChange: (message: DirectorMessage, mention: DirectorMention | null) => void;
  readonly onCaret: (mention: DirectorMention | null) => void;
  readonly onKeyDown: (event: KeyboardEvent) => boolean;
  readonly onOpenScriptSettings?: (() => void) | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const latest = useRef(props);
  const displayed = useRef(props.value);
  useLayoutEffect(() => {
    const placeholderChanged = latest.current.placeholder !== props.placeholder;
    latest.current = props;
    const current = editor.current;
    if (!current) return;
    if (props.value !== displayed.current) {
      displayed.current = props.value;
      current.commands.setContent(toDocument(props.value), { emitUpdate: false });
      current.commands.setTextSelection(current.state.doc.content.size - 1);
    } else if (placeholderChanged) {
      current.view.dispatch(current.state.tr);
    }
    const field = current.view.dom;
    field.setAttribute("role", props.listId ? "combobox" : "textbox");
    if (props.listId) {
      field.setAttribute("aria-controls", props.listId);
      field.setAttribute("aria-expanded", "true");
      field.setAttribute("aria-autocomplete", "list");
    } else {
      field.removeAttribute("aria-controls");
      field.removeAttribute("aria-expanded");
      field.removeAttribute("aria-autocomplete");
    }
    if (props.optionId) field.setAttribute("aria-activedescendant", props.optionId);
    else field.removeAttribute("aria-activedescendant");
    if (props.hintId) field.setAttribute("aria-describedby", props.hintId);
    else field.removeAttribute("aria-describedby");
  }, [props]);

  useLayoutEffect(() => {
    if (!host.current) return;
    let frame = 0;
    const instance = new Editor({
      element: host.current,
      extensions: [...extensions, Placeholder.configure({ placeholder: () => latest.current.placeholder ?? placeholder })],
      content: toDocument(displayed.current),
      editorProps: {
        attributes: { class: "tv-director__message-input", role: "textbox", "aria-multiline": "true", "aria-label": "给 TV Director 的消息" },
        handleKeyDown: (view, event) => !view.composing && !event.isComposing && event.keyCode !== 229 &&
          !(event.target instanceof Element && event.target.closest("[data-edit-script-settings]")) && latest.current.onKeyDown(event),
        handleDOMEvents: { click: (_view, event) => {
          if (!(event.target instanceof Element && event.target.closest("[data-edit-script-settings]"))) return false;
          latest.current.onOpenScriptSettings?.();
          return true;
        }, compositionend: () => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            const message = fromDocument(instance);
            displayed.current = message;
            latest.current.onChange(message, currentMention(instance));
          });
          return false;
        } },
      },
      onUpdate({ editor }) {
        const message = fromDocument(editor);
        displayed.current = message;
        latest.current.onChange(message, currentMention(editor));
      },
      onSelectionUpdate({ editor, transaction }) {
        if (!transaction.docChanged) latest.current.onCaret(currentMention(editor));
      },
    });
    instance.registerPlugin(new Plugin({
      filterTransaction: (transaction, state) => !transaction.docChanged ||
        transaction.doc.textBetween(0, transaction.doc.content.size, "\n", "\ufffc").length <= DIRECTOR_MESSAGE_LIMIT ||
        transaction.doc.content.size < state.doc.content.size,
    }));
    editor.current = instance;
    const session: DirectorMessageEditor = {
      focus: () => instance.commands.focus(undefined, { scrollIntoView: false }),
      contains: target => target instanceof window.Node && instance.view.dom.contains(target),
      insertReference: (mention, reference) => {
        const active = currentMention(instance);
        if (!active || active.start !== mention.start || active.end !== mention.end) return false;
        if (directorMessageText(displayed.current).length - (active.end - active.start) + directorReferenceLabel(reference).length + 2 > DIRECTOR_MESSAGE_LIMIT) return false;
        return instance.chain().insertContentAt({ from: active.start, to: active.end }, [
          { type: referenceName, attrs: { reference } }, { type: "text", text: " " },
        ]).focus(undefined, { scrollIntoView: false }).run();
      },
    };
    const ref = latest.current.editorRef;
    if (typeof ref === "function") ref(session);
    else if (ref) ref.current = session;
    return () => {
      cancelAnimationFrame(frame);
      if (typeof ref === "function") ref(null);
      else if (ref) ref.current = null;
      editor.current = null;
      instance.destroy();
    };
  }, []);

  return <div className="tv-director__editor" ref={host} />;
}
