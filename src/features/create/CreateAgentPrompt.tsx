import { useCallback, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from "react";
import { createPortal } from "react-dom";
import { baseKeymap } from "@tiptap/pm/commands";
import { history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import { Schema, type Node } from "@tiptap/pm/model";
import { EditorState, TextSelection, type Command } from "@tiptap/pm/state";
import { Decoration, DecorationSet, EditorView } from "@tiptap/pm/view";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { toast } from "../../lib/toast";
import { agentReferenceChoices, CreateAgentReferenceMenu, type AgentReferenceChoice, type AgentReferenceContent } from "./CreateAgentReferenceMenu";
import { AgentSkillOptions } from "./CreateAgentSkillSelect";
import { AGENT_PROMPT_MAX_LENGTH, filterAgentSkills, type AgentPromptContent, type AgentSkill, type AgentSubject } from "./createAgentModel";
import { agentPromptText, type AgentReferenceOption } from "./createAgentPromptDraft";
import { JIMENG_ICONS } from "./jimengIcons";
import { useCreateFloatingLayerAnchor, useDismissOnOutside } from "./useFloatingLayerAnchor";
import { createReferenceDisplayName } from "./useCreateSession";

type SkillIdentity = { readonly id: string; readonly name: string };
type SlashMatch = { from: number; to: number; query: string };
type ReferenceMenu = { anchor: HTMLElement; match: null } | { anchor: null; match: SlashMatch };
const skillHelp = "解释一下这个技能的使用方法";

export interface CreateAgentPromptHandle {
  selectSkill: (skill: SkillIdentity | null) => void;
  openSkills: () => void;
  toggleReferences: (anchor: HTMLElement) => void;
  insertReference: (option: AgentReferenceOption) => void;
  insertDroppedReferences: (
    point: { readonly left: number; readonly top: number },
    load: () => Promise<readonly AgentReferenceOption[]>,
  ) => void;
}

const schema = new Schema({
  nodes: {
    doc: { content: "paragraph" },
    paragraph: { content: "inline*", whitespace: "pre", toDOM: () => ["div", 0] },
    text: { group: "inline" },
    skill: {
      group: "inline", inline: true, atom: true, selectable: false, draggable: true,
      attrs: { id: {}, name: {} },
      toDOM: node => ["span", { "data-agent-skill-id": node.attrs["id"] }, node.attrs["name"] as string],
      leafText: node => node.attrs["name"] as string,
    },
    reference: {
      group: "inline", inline: true, atom: true, selectable: false,
      attrs: { reference: {}, label: {} },
      toDOM: node => ["span", {
        class: "create-agent-inline-reference",
        "data-agent-reference": (node.attrs["reference"] as AgentReferenceContent).type,
        contenteditable: "false",
      }, String(node.attrs["label"])],
      leafText: node => `@${String(node.attrs["label"])}`,
    },
  },
});
const skillType = schema.nodes.skill!;
const referenceType = schema.nodes.reference!;
const templateSlots = /［输入(?:技能名称|清晰、明确的技能描述)］/gu;

function resourceNode({ resourceId, reference }: AgentReferenceOption) {
  return referenceType.create({
    reference: { type: "reference-resource", resourceId, mediaType: reference.mediaType } satisfies AgentReferenceContent,
    label: createReferenceDisplayName(reference.name),
  });
}

function skillTemplateRanges(state: EditorState) {
  const paragraph = state.doc.firstChild;
  if (!paragraph) return [];
  const text = paragraph.textBetween(0, paragraph.content.size, "", "\ufffc");
  return Array.from(text.matchAll(templateSlots), match => ({
    from: (match.index ?? 0) + 1,
    to: (match.index ?? 0) + match[0].length + 1,
  }));
}

function findSlash(state: EditorState): SlashMatch | null {
  const { empty, $from } = state.selection;
  if (!empty) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, "", "\ufffc");
  const match = /(?:^|\s)\/([^\s/]{0,48})$/u.exec(before);
  const query = match?.[1];
  return query === undefined ? null : { from: $from.pos - query.length - 1, to: $from.pos, query };
}

function findReferenceMatch(state: EditorState, from: number | null): SlashMatch | null {
  const { empty, to } = state.selection;
  if (from === null || !empty || to <= from) return null;
  const match = /^@([^\s@/\ufffc]{0,48})$/u.exec(state.doc.textBetween(from, to, "", "\ufffc"));
  return match ? { from, to, query: match[1] ?? "" } : null;
}

function hasOnlySkill(state: EditorState) {
  const paragraph = state.doc.firstChild;
  return paragraph?.childCount === 1 && paragraph.firstChild?.type === skillType;
}

function addSkillHelp(state: EditorState, dispatch?: Parameters<Command>[1]) {
  if (!hasOnlySkill(state)) return false;
  const end = state.doc.content.size - 1;
  dispatch?.(state.tr.insertText(skillHelp, end).scrollIntoView());
  return true;
}

function skillHelpWidget() {
  const node = document.createElement("span");
  node.className = "create-agent-inline-skill__hint";
  node.textContent = skillHelp;
  node.contentEditable = "false";
  const key = document.createElement("kbd");
  key.textContent = "Tab";
  node.append(key);
  return node;
}

function readDocument(doc: Node): AgentPromptContent[] {
  const contents: AgentPromptContent[] = [];
  doc.firstChild?.forEach(node => {
    if (node.type === skillType) {
      contents.push({ type: "skill", id: String(node.attrs["id"]), displayName: String(node.attrs["name"]) });
    } else if (node.type === referenceType) {
      contents.push(node.attrs["reference"] as AgentReferenceContent);
    } else if (node.text) contents.push({ type: "text", text: node.text });
  });
  return contents;
}

function promptDocument(contents: readonly AgentPromptContent[], options: readonly AgentReferenceOption[]) {
  const labels = new Map(options.map(option => [option.resourceId, createReferenceDisplayName(option.reference.name)]));
  const nodes = contents.flatMap((part): Node[] => {
    if (part.type === "text") return part.text ? [schema.text(part.text)] : [];
    if (part.type === "skill") return [skillType.create({ id: part.id, name: part.displayName })];
    const label = part.type === "subject" ? part.name : labels.get(part.resourceId);
    return label === undefined ? [] : [referenceType.create({ reference: part, label })];
  });
  return schema.node("doc", null, schema.node("paragraph", null, nodes));
}

const insertLine: Command = (state, dispatch) => {
  dispatch?.(state.tr.insertText("\n").scrollIntoView());
  return true;
};

function deleteAdjacentTag(before: boolean): Command {
  return (state, dispatch) => {
    const { empty, $from } = state.selection;
    const adjacent = before ? $from.nodeBefore : $from.nodeAfter;
    if (!empty || !adjacent || (adjacent.type !== skillType && adjacent.type !== referenceType)) return false;
    const from = $from.pos - Number(before);
    dispatch?.(state.tr.delete(from, from + 1));
    return true;
  };
}

const plugins = [
  history(),
  keymap({ "Mod-z": undo, "Shift-Mod-z": redo, "Mod-y": redo, Enter: insertLine, "Shift-Enter": insertLine, Tab: addSkillHelp,
    Backspace: deleteAdjacentTag(true), Delete: deleteAdjacentTag(false) }),
  keymap(baseKeymap),
];

export function CreateAgentPrompt({
  contents, referenceOptions, subjects, skills, inline, creatingSkill, onChange, onSubmit, onReferenceOpenChange,
  onOpenAssetLibrary, onCreateSubject, onEditSubject, onPasteReferences, ref,
}: {
  readonly contents: readonly AgentPromptContent[];
  readonly referenceOptions: readonly AgentReferenceOption[];
  readonly subjects: readonly AgentSubject[];
  readonly skills: readonly AgentSkill[];
  readonly inline: boolean;
  readonly creatingSkill: boolean;
  readonly onChange: (contents: readonly AgentPromptContent[]) => void;
  readonly onSubmit: () => boolean;
  readonly onPasteReferences: (files: readonly File[]) => Promise<readonly AgentReferenceOption[]>;
  readonly onReferenceOpenChange: (open: boolean) => void;
  readonly onOpenAssetLibrary: () => void;
  readonly onCreateSubject: () => void;
  readonly onEditSubject: (id: string) => void;
  readonly ref: Ref<CreateAgentPromptHandle>;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const typedAt = useRef<number | null>(null);
  const ignoredSlash = useRef<number | null>(null);
  const [slash, setSlash] = useState<SlashMatch | null>(null);
  const [focusedId, setFocusedId] = useState<string>();
  const suggestionsId = useId();
  const options = useMemo(() => filterAgentSkills(skills, slash?.query ?? ""), [skills, slash?.query]);
  const current = useRef({ contents, referenceOptions, creatingSkill, onChange, onSubmit, onPasteReferences });
  const suggestion = useRef({ options, focusedId });
  const [referenceMenu, setReferenceMenu] = useState<ReferenceMenu | null>(null);
  const referenceMenuState = useRef<ReferenceMenu | null>(null);
  const referenceAnchor = useRef<HTMLElement | null>(null);
  const [category, setCategory] = useState("全部");
  const [activeReference, setActiveReference] = useState<string>();
  const referenceListId = useId();
  const query = referenceMenu?.match?.query ?? "";
  const choices = useMemo(() => referenceMenu ? agentReferenceChoices(referenceOptions, subjects, category, query) : [],
    [referenceMenu, referenceOptions, subjects, category, query]);
  const referenceIndex = choices.findIndex(choice => choice.key === activeReference);
  const referenceSuggestion = useRef({ choices, referenceIndex });
  const updateReferenceMenu = useCallback((next: ReferenceMenu | null) => {
    referenceMenuState.current = next;
    referenceAnchor.current = next?.anchor ?? mount.current;
    setReferenceMenu(next);
    setActiveReference(undefined);
  }, []);
  const dismissReference = useCallback(() => {
    typedAt.current = null;
    updateReferenceMenu(null);
  }, [updateReferenceMenu]);
  const dismiss = useCallback(() => {
    if (editor.current) ignoredSlash.current = findSlash(editor.current.state)?.from ?? null;
    setSlash(null);
    setFocusedId(undefined);
  }, []);
  const caretRect = useCallback(() => {
    const view = editor.current;
    if (!view || !slash) return new DOMRect();
    const point = view.coordsAtPos(slash.from);
    return new DOMRect(point.left, point.top, 1, point.bottom - point.top);
  }, [slash]);
  const { ref: suggestionPopup, layerId } = useCreateFloatingLayerAnchor<HTMLDivElement>({
    open: slash !== null, anchorRef: mount, anchorRect: caretRect, minWidth: 365, maxWidth: 365,
    maxHeight: 314, leftOffset: 0, gap: 8, preferAbove: !inline,
  });
  useDismissOnOutside(slash !== null, suggestionPopup, mount, dismiss, layerId);
  useEscapeHandler({ canHandle: () => slash !== null, handle: dismiss }, slash !== null);
  const referenceRect = useCallback(() => {
    const view = editor.current;
    if (!view || !referenceMenu?.match) return referenceAnchor.current?.getBoundingClientRect() ?? new DOMRect();
    const point = view.coordsAtPos(referenceMenu.match.from);
    return new DOMRect(point.left, point.top, 1, point.bottom - point.top);
  }, [referenceMenu]);
  const { ref: referencePopup, layerId: referenceLayerId } = useCreateFloatingLayerAnchor<HTMLDivElement>({
    open: referenceMenu !== null, anchorRef: referenceAnchor, anchorRect: referenceRect, minWidth: 336,
    maxHeight: 400, preferAbove: !inline, leftOffset: referenceMenu?.anchor ? -16 : 0,
  });
  useDismissOnOutside(referenceMenu !== null, referencePopup, referenceAnchor, dismissReference, referenceLayerId);
  useEscapeHandler({ canHandle: () => referenceMenu !== null, handle: dismissReference }, referenceMenu !== null);

  useLayoutEffect(() => {
    current.current = { contents, referenceOptions, creatingSkill, onChange, onSubmit, onPasteReferences };
    suggestion.current = { options, focusedId };
    referenceSuggestion.current = { choices, referenceIndex };
  });

  const referenceOpen = referenceMenu !== null;
  useLayoutEffect(() => {
    onReferenceOpenChange(referenceOpen);
  }, [onReferenceOpenChange, referenceOpen]);

  useLayoutEffect(() => {
    const dom = editor.current?.dom;
    if (!dom || !referenceOpen) return;
    dom.setAttribute("aria-controls", referenceListId);
    if (referenceIndex >= 0) dom.setAttribute("aria-activedescendant", `${referenceListId}-${referenceIndex}`);
    return () => {
      dom.removeAttribute("aria-controls");
      dom.removeAttribute("aria-activedescendant");
    };
  }, [referenceIndex, referenceListId, referenceOpen]);

  function pickSuggestion(skill: AgentSkill) {
    const view = editor.current;
    if (view) applySkill(view, skill, slash ?? undefined);
  }

  const insertReferenceNodes = useCallback((
    view: EditorView,
    nodes: readonly Node[],
    { from, to }: { readonly from: number; readonly to: number },
    options: readonly AgentReferenceOption[],
  ) => {
    const transaction = view.state.tr.replaceWith(from, to, nodes);
    if (agentPromptText(readDocument(transaction.doc), options, "mention").length > AGENT_PROMPT_MAX_LENGTH) {
      toast.error("提示词已达到字数上限。");
      return;
    }
    dismissReference();
    view.dispatch(transaction.setSelection(TextSelection.create(transaction.doc, from + nodes.length)).scrollIntoView());
    view.focus();
  }, [dismissReference]);

  const pickReference = useCallback((choice: AgentReferenceChoice) => {
    const view = editor.current;
    const menu = referenceMenuState.current;
    if (!view || !menu) return;
    const node = referenceType.create({ reference: choice.content, label: choice.label });
    insertReferenceNodes(view, [node], menu.match ?? view.state.selection, current.current.referenceOptions);
  }, [insertReferenceNodes]);

  const insertImportedReferences = useCallback(async (
    view: EditorView,
    load: () => Promise<readonly AgentReferenceOption[]>,
  ) => {
    const imported = await load();
    if (!imported.length || editor.current !== view || view.isDestroyed) return;
    const nodes = imported.map(resourceNode);
    insertReferenceNodes(view, nodes, view.state.selection, [...current.current.referenceOptions, ...imported]);
  }, [insertReferenceNodes]);

  useLayoutEffect(() => {
    if (!mount.current) return;
    const view = new EditorView(mount.current, {
      state: EditorState.create({ doc: promptDocument(current.current.contents, current.current.referenceOptions), plugins }),
      attributes: { class: "create-agent-prompt-editor", role: "textbox", "aria-label": "提示词", "aria-multiline": "true" },
      decorations(state) {
        if (current.current.creatingSkill) {
          return DecorationSet.create(state.doc, skillTemplateRanges(state)
            .map(({ from, to }) => Decoration.inline(from, to, { class: "create-agent-inline-skill__slot" })));
        }
        return hasOnlySkill(state) ? DecorationSet.create(state.doc, [
          Decoration.widget(state.doc.content.size - 1, skillHelpWidget, { key: "skill-help", side: 1 }),
        ]) : null;
      },
      dispatchTransaction(transaction) {
        const previous = findSlash(view.state);
        view.updateState(view.state.apply(transaction));
        if (transaction.docChanged) {
          current.current.onChange(readDocument(view.state.doc));
        }
        if (transaction.docChanged || transaction.selectionSet) {
          const open = referenceMenuState.current;
          if (!open?.anchor) {
            const match = findReferenceMatch(view.state, typedAt.current);
            if (!match && open) dismissReference();
            else if (match && (match.from !== open?.match?.from || match.to !== open.match.to || match.query !== open.match.query)) {
              if (!open) setCategory("全部");
              updateReferenceMenu({ anchor: null, match });
            }
          }
          const match = findSlash(view.state);
          if (!match) ignoredSlash.current = null;
          const next = !referenceMenuState.current && match && match.from !== ignoredSlash.current ? match : null;
          if (previous?.from !== next?.from || previous?.query !== next?.query) setFocusedId(undefined);
          setSlash(previous => previous?.from === next?.from && previous?.to === next?.to && previous?.query === next?.query ? previous : next);
        }
      },
      handleTextInput(active, from, to, value) {
        if (active.composing || value !== "@") return false;
        const before = active.state.doc.resolve(from).nodeBefore;
        if (before?.isText && /[a-z0-9._+-]$/iu.test(before.text ?? "")) return false;
        typedAt.current = from;
        active.dispatch(active.state.tr.insertText(value, from, to));
        return true;
      },
      handleKeyDown(active, event) {
        if (active.composing || event.isComposing || event.keyCode === 229) return false;
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) return current.current.onSubmit();
        if (referenceMenuState.current) {
          const { choices, referenceIndex } = referenceSuggestion.current;
          if (choices.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
            const direction = event.key === "ArrowDown" ? 1 : -1;
            const next = referenceIndex < 0 ? (direction > 0 ? 0 : choices.length - 1)
              : (referenceIndex + direction + choices.length) % choices.length;
            setActiveReference(choices[next]?.key);
            document.getElementById(`${referenceListId}-${next}`)?.scrollIntoView({ block: "nearest" });
            return true;
          }
          const selected = event.key === "Enter" ? choices[Math.max(0, referenceIndex)] : undefined;
          if (selected) {
            pickReference(selected);
            return true;
          }
        }
        if (current.current.creatingSkill && event.key === "Tab" && !event.shiftKey) {
          const slot = skillTemplateRanges(active.state).find(range => range.to > active.state.selection.to);
          if (slot) {
            active.dispatch(active.state.tr.setSelection(TextSelection.create(active.state.doc, slot.from, slot.to)));
            return true;
          }
        }
        const match = findSlash(active.state);
        if (!match || match.from === ignoredSlash.current) return false;
        const { options, focusedId } = suggestion.current;
        const index = options.findIndex(item => item.id === focusedId);
        if (options.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
          const next = index < 0 ? (event.key === "ArrowDown" ? 0 : options.length - 1)
            : (index + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
          setFocusedId(options[next]?.id);
          suggestionPopup.current?.querySelectorAll("button")[next]?.scrollIntoView({ block: "nearest" });
          return true;
        }
        const picked = event.key === "Enter" && index >= 0 ? options[index] : undefined;
        if (!picked) return false;
        applySkill(active, picked, match);
        return true;
      },
      handleClick(active, pos) {
        if (!current.current.creatingSkill) return false;
        const slot = skillTemplateRanges(active.state).find(range => pos >= range.from && pos <= range.to);
        if (!slot) return false;
        active.dispatch(active.state.tr.setSelection(TextSelection.create(active.state.doc, slot.from, slot.to)));
        return true;
      },
      handleDrop(_, __, slice, moved) {
        return !moved && !!slice.content.content.some(node => node.type === skillType || node.firstChild?.type === skillType);
      },
      handlePaste(active, event) {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length) {
          void insertImportedReferences(active, () => current.current.onPasteReferences(files));
          return true;
        }
        const text = event.clipboardData?.getData("text/plain");
        if (text === undefined) return false;
        active.dispatch(active.state.tr.insertText(text.replace(/\r\n?/g, "\n")));
        return true;
      },
      nodeViews: {
        skill(node, active, getPos) {
          const dom = document.createElement("span");
          dom.className = "create-agent-inline-skill__wrapper";
          dom.contentEditable = "false";
          dom.dataset["agentSkillId"] = node.attrs["id"] as string;
          const name = String(node.attrs["name"]);
          const button = document.createElement("button");
          button.type = "button";
          button.className = "create-agent-inline-skill";
          button.setAttribute("aria-label", name);
          const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          svg.setAttribute("viewBox", JIMENG_ICONS.skill.vb);
          svg.setAttribute("aria-hidden", "true");
          svg.innerHTML = JIMENG_ICONS.skill.raw;
          button.append(svg, name);
          button.addEventListener("click", () => {
            const pos = getPos();
            if (pos == null) return;
            active.dispatch(active.state.tr.setSelection(TextSelection.create(active.state.doc, pos + node.nodeSize)));
            active.focus();
          });
          dom.append(button);
          return { dom, stopEvent: event => event.type === "click" && event.target instanceof globalThis.Node && button.contains(event.target) };
        },
      },
    });
    editor.current = view;
    return () => { editor.current = null; view.destroy(); };
  }, [dismissReference, insertImportedReferences, pickReference, referenceListId, suggestionPopup, updateReferenceMenu]);

  useLayoutEffect(() => {
    const view = editor.current;
    if (!view || view.composing) return;
    const doc = promptDocument(contents, referenceOptions);
    const start = view.state.doc.content.findDiffStart(doc.content);
    const end = view.state.doc.content.findDiffEnd(doc.content);
    if (start === null || end === null) return;
    if (referenceMenuState.current) dismissReference();
    ignoredSlash.current = null;
    const overlap = Math.max(0, start - Math.min(end.a, end.b));
    const transaction = view.state.tr.replace(start, end.a + overlap, doc.slice(start, end.b + overlap)).setMeta("addToHistory", false);
    view.updateState(view.state.apply(transaction));
    setSlash(null);
  }, [contents, dismissReference, referenceOptions]);

  useImperativeHandle(ref, () => ({
    selectSkill(skill) {
      const view = editor.current;
      if (view) applySkill(view, skill);
    },
    openSkills() {
      const view = editor.current;
      if (!view) return;
      dismissReference();
      ignoredSlash.current = null;
      view.dispatch(view.state.tr.insertText("/"));
      view.focus();
    },
    toggleReferences(anchor) {
      const view = editor.current;
      if (!view) return;
      if (referenceMenuState.current?.anchor === anchor) { dismissReference(); return; }
      typedAt.current = null;
      dismiss();
      setCategory("全部");
      updateReferenceMenu({ anchor, match: null });
      view.focus();
    },
    insertReference(option) {
      const view = editor.current;
      if (!view) return;
      insertReferenceNodes(view, [resourceNode(option)], referenceMenuState.current?.match ?? view.state.selection,
        current.current.referenceOptions);
    },
    insertDroppedReferences(point, load) {
      const view = editor.current;
      if (!view) return;
      if (view.dom.contains(document.elementFromPoint(point.left, point.top))) {
        const position = view.posAtCoords(point);
        if (position) {
          view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(position.pos))));
        }
      }
      void insertImportedReferences(view, load);
    },
  }), [dismiss, dismissReference, insertImportedReferences, insertReferenceNodes, updateReferenceMenu]);

  return <>
    <div ref={mount} />
    {slash && createPortal(<div ref={suggestionPopup} className="create-agent-skill-popup create-agent-skill-popup--slash">
      <AgentSkillOptions id={suggestionsId} skills={options} selectedId={contents.find(part => part.type === "skill")?.id}
        focusedId={focusedId} onPick={pickSuggestion} />
    </div>, document.body)}
    {referenceMenu && createPortal(<CreateAgentReferenceMenu
      layerRef={referencePopup} listId={referenceListId} category={category} query={query}
      subjectCount={subjects.length} choices={choices} activeIndex={referenceIndex}
      onCategoryChange={type => { setCategory(type); setActiveReference(undefined); editor.current?.focus(); }}
      onPick={pickReference}
      onAddAssets={() => { dismissReference(); onOpenAssetLibrary(); }}
      onCreateSubject={() => { dismissReference(); onCreateSubject(); }}
      onEditSubject={id => { dismissReference(); onEditSubject(id); }}
    />, document.body)}
  </>;
}

function applySkill(view: EditorView, skill: SkillIdentity | null, slash?: SlashMatch) {
  const { state } = view;
  let previous: number | undefined;
  state.doc.firstChild?.forEach((node, offset) => { if (node.type === skillType) previous = offset + 1; });
  const transaction = state.tr;
  if (slash) transaction.delete(slash.from, slash.to);
  if (previous !== undefined) {
    const pos = transaction.mapping.map(previous);
    transaction.delete(pos, pos + 1);
  }
  if (skill) {
    const pos = transaction.mapping.map(slash?.from ?? previous ?? state.selection.from);
    transaction.insert(pos, skillType.create(skill));
    transaction.setSelection(TextSelection.create(transaction.doc, pos + 1));
  }
  view.dispatch(transaction);
  view.focus();
}
