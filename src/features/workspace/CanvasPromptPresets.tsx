import { useCallback, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import type { PromptContentEditorSession } from "../../lib/promptContent";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { readCanvasPromptPresets, updateCanvasPromptPresets, type CanvasPromptPreset as Preset } from "./canvasPromptPresetShelf";
import "./CanvasPromptPresets.css";

export function CanvasPromptPresets({ sessionRef }: {
  readonly sessionRef: RefObject<PromptContentEditorSession | null>;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <button ref={trigger} type="button" className="canvas-gen-node__tool-chip" aria-haspopup="dialog"
      aria-expanded={open} onClick={() => setOpen(true)}>
      <LibTVMediaIcon name="prompt-optimize" size={13} /><span>提示词预设</span>
    </button>
    {open ? <PromptPresetsDialog returnFocusRef={trigger} sessionRef={sessionRef} onClose={close} /> : null}
  </>;
}

function PromptPresetsDialog({ returnFocusRef, sessionRef, onClose }: {
  readonly returnFocusRef: RefObject<HTMLButtonElement | null>;
  readonly sessionRef: RefObject<PromptContentEditorSession | null>;
  readonly onClose: () => void;
}) {
  const [stored, setStored] = useState<{ presets: Preset[]; error?: unknown }>(() => {
    try { return { presets: readCanvasPromptPresets() }; }
    catch (error) { return { presets: [], error }; }
  });
  const [draft, setDraft] = useState<Preset | null>(null);
  const [filter, setFilter] = useState("");
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const trap = useModalFocusTrap({ active: true, returnFocusRef, onEscape: onClose });
  const persist = (edit: (latest: Preset[]) => Preset[]) => {
    try {
      const presets = updateCanvasPromptPresets(edit);
      setStored({ presets });
      setError(null);
      return true;
    } catch (failure) { setError(failure); return false; }
  };
  const query = filter.trim().toLowerCase();
  const results = stored.presets.filter(({ name, text }) => `${name}\n${text}`.toLowerCase().includes(query));
  return createPortal(<div className="canvas-video-modal-scrim"><div ref={trap.ref} {...trap.containerProps}
    className="canvas-video-modal canvas-prompt-presets" role="dialog" aria-modal="true" aria-label="提示词预设" tabIndex={-1}>
    <header><strong>提示词预设</strong><button type="button" aria-label="关闭提示词预设" onClick={onClose}><LibTVMediaIcon name="close" size={16} /></button></header>
    {draft ? <form className="canvas-prompt-presets__form" onSubmit={event => {
      event.preventDefault();
      const preset = { ...draft, name: draft.name.trim(), text: draft.text.trim() };
      if (!preset.name || !preset.text) return;
      if (persist(latest => [preset, ...latest.filter(item => item.id !== preset.id)])) { setDraft(null); setFilter(""); }
    }}>
      <label>预设名称<input autoFocus required maxLength={80} value={draft.name} onChange={event => setDraft({ ...draft, name: event.currentTarget.value })} /></label>
      <label>提示词<textarea required rows={7} value={draft.text} onChange={event => setDraft({ ...draft, text: event.currentTarget.value })} /></label>
      <small>预设保存文字，素材和附件仍保留在原节点。</small>
      <div className="canvas-prompt-presets__actions"><button type="button" onClick={() => { setDraft(null); setError(null); }}>取消</button>
        <button type="submit" disabled={!draft.name.trim() || !draft.text.trim()}>保存预设</button></div>
    </form> : <>
      <div className="canvas-prompt-presets__actions"><input aria-label="搜索我的预设" placeholder="搜索我的预设" value={filter} onChange={event => setFilter(event.currentTarget.value)} />
        <button type="button" disabled={!!stored.error} onClick={() => {
          setDraft({ id: crypto.randomUUID(), name: "", text: sessionRef.current?.read().plainText ?? "" });
          setDeleteId(null);
        }}>保存为预设</button></div>
      <div className="canvas-prompt-presets__list" aria-label="我的预设">
        {results.length === 0 ? <p>{query ? "没有匹配的预设" : "暂无预设，可将当前提示词保存为预设。"}</p> : null}
        {results.map(preset => <article key={preset.id}>
          <strong>{preset.name}</strong><p>{preset.text}</p>
          <div className="canvas-prompt-presets__actions">
            {deleteId === preset.id ? <><span>删除此预设？</span><button type="button" onClick={() => setDeleteId(null)}>取消</button>
              <button type="button" onClick={() => { if (persist(latest => latest.filter(item => item.id !== preset.id))) setDeleteId(null); }}>确认删除</button></> : <>
              <button type="button" onClick={() => setDraft(preset)}>编辑</button>
              <button type="button" onClick={() => setDeleteId(preset.id)}>删除</button>
              <button type="button" onClick={() => {
                const session = sessionRef.current;
                if (!session) { setError("提示词编辑器尚未就绪。"); return; }
                session.pastePlainText(preset.text);
                onClose();
              }}>插入提示词</button></>}
          </div>
        </article>)}
      </div>
    </>}
    {error || stored.error ? <ErrorAlert error={error || stored.error} /> : null}
  </div></div>, document.body);
}
