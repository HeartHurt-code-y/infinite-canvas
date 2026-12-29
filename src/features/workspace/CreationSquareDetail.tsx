import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronLeft, ChevronRight, Copy, Pencil, Star, X } from "lucide-react";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { ImeInput, ImeTextarea } from "../../components/ImeTextField";
import type { CanvasPromptPreset } from "./canvasPromptPresetShelf";
import { savedAudioVoices } from "./CanvasAudioLibrary";
import { CharacterVoicePicker, type CharacterVoice } from "./CharacterVoicePicker";
import { CHARACTER_VOICES } from "./characterStudioVoices";
import { squareTabs, type SquareItem } from "./creationSquareCatalog";

export function SquareModal({ label, variant, onClose, children }: {
  label: string;
  variant: "library" | "detail" | "form" | "palette" | "guide";
  onClose: () => void;
  children: ReactNode;
}) {
  const trap = useModalFocusTrap({ active: true, onEscape: onClose });
  return createPortal(
    <div className="canvas-square-overlay" data-variant={variant} onPointerDown={event => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section ref={trap.ref} {...trap.containerProps} role="dialog" aria-modal="true" aria-label={label}
        className={`canvas-square-dialog canvas-square-dialog--${variant}`}>{children}</section>
    </div>,
    document.body,
  );
}

function ModalClose({ onClick }: { onClick: () => void }) {
  return <button type="button" className="canvas-square-dialog__close" aria-label="关闭" onClick={onClick}>
    <X size={18} aria-hidden="true" />
  </button>;
}

export function CreationSquareDetail({ item, previous, next, favorite, busy, onFavorite, onClose, onUse, onEdit, onCopy, onCreateRole,
  selectedVoice, onVoiceChange }: {
  item: SquareItem;
  previous?: (() => void) | undefined;
  next?: (() => void) | undefined;
  favorite: boolean;
  busy: boolean;
  onFavorite?: (() => void) | undefined;
  onClose: () => void;
  onUse: () => void;
  onEdit?: (() => void) | undefined;
  onCopy?: (() => void) | undefined;
  onCreateRole: () => void;
  selectedVoice?: CharacterVoice | undefined;
  onVoiceChange: (voice: CharacterVoice | undefined) => void;
}) {
  const [activeImage, setActiveImage] = useState(0);
  const [voicePicker, setVoicePicker] = useState(false);
  const [voiceSource, setVoiceSource] = useState<"official" | "mine">("official");
  const category = squareTabs.find(tab => tab.id === item.category)?.label ?? "";
  const role = item.category === "character";
  const image = role ? item.gallery[activeImage]?.src : "image" in item ? item.image : undefined;
  if (item.category === "style" || item.category === "rhythm" || item.category === "effect") {
    const author = "guide" in item ? item.guide.author : item.effect.author;
    const createdAt = "guide" in item ? item.guide.createdAt : undefined;
    const uses = "guide" in item ? item.guide.uses : item.effect.uses;
    return <SquareModal label={item.name + " · " + category + "详情"} variant="guide" onClose={onClose}>
      <div className="canvas-square-guide__preview">
        {previous || next ? <div className="canvas-square-guide__pages">
          <button type="button" aria-label="上一个" disabled={!previous} onClick={previous}><ChevronLeft size={18} /></button>
          <button type="button" aria-label="下一个" disabled={!next} onClick={next}><ChevronRight size={18} /></button>
        </div> : null}
        {image ? <img src={image} alt={item.name} draggable={false} /> : null}
      </div>
      <aside className="canvas-square-guide__description">
        <header className="canvas-square-detail__header"><h2>{item.name}</h2><ModalClose onClick={onClose} /></header>
        <div className="canvas-square-guide__info">
          {"guide" in item && item.guide.instruction ? <p>{item.guide.instruction}</p> : null}
          <dl className="canvas-square-detail__effect">
            <div><dt>创作者</dt><dd>{author || "—"}</dd></div>
            <div><dt>创建于</dt><dd>{createdAt ?? "—"}</dd></div>
            <div><dt>应用次数</dt><dd>{uses?.toLocaleString("zh-CN") ?? "—"}</dd></div>
            {"effect" in item ? <div><dt>适配模型</dt><dd>{item.effect.models.join(" · ")}</dd></div> : null}
          </dl>
        </div>
        <footer className="canvas-square-detail__footer">
          {onFavorite ? <button type="button" className="canvas-square__secondary"
            aria-pressed={favorite} onClick={onFavorite}>{favorite ? "取消收藏" : "收藏"}</button> : null}
          <button type="button" className="canvas-square__primary" disabled={busy} onClick={onUse}>添加到画布</button>
        </footer>
      </aside>
    </SquareModal>;
  }
  return <SquareModal label={item.name + " · " + category + "详情"} variant="detail" onClose={onClose}>
    <header className="canvas-square-detail__header">
      <div className="canvas-square-detail__pager">
        <button type="button" aria-label="上一个" disabled={!previous} onClick={previous}><ChevronLeft size={18} /></button>
        <button type="button" aria-label="下一个" disabled={!next} onClick={next}><ChevronRight size={18} /></button>
      </div>
      <h2>{item.name}</h2>
      {onCopy ? <button type="button" aria-label="复制提示词" onClick={onCopy}><Copy size={15} /></button> : null}
      <ModalClose onClick={onClose} />
    </header>
    <div className={`canvas-square-detail__content${role ? " is-character" : ""}`}>
      {image ? <div className="canvas-square-detail__media">
        <img src={image} alt={role ? item.gallery[activeImage]?.label ?? "" : ""} draggable={false} />
      </div> : null}
      {role ? <div className="canvas-square-detail__role-assets">
        {item.gallery.length > 1 ? <div className="canvas-square-detail__gallery" role="group" aria-label="角色资产">
          {item.gallery.map(({ label, src }, index) => (
          <button type="button" key={src} aria-pressed={activeImage === index} aria-label={label}
            onClick={() => setActiveImage(index)}><img src={src} alt="" loading="lazy" draggable={false} /><span>{label}</span></button>
          ))}
        </div> : null}
        <button type="button" className="canvas-square__secondary" aria-label="选择角色音色" aria-expanded={voicePicker}
          onClick={() => setVoicePicker(!voicePicker)}>{selectedVoice?.name ?? "选择角色音色"}</button>
      </div> : null}
      {"prompt" in item ? <p className="canvas-square-detail__text">{item.prompt.text}</p> : null}
    </div>
    {role && voicePicker ? <div className="canvas-square-detail__voices" aria-label="角色音色">
      <div className="canvas-square-detail__voice-tabs">
        <button type="button" aria-pressed={voiceSource === "official"} onClick={() => setVoiceSource("official")}>音色库</button>
        <button type="button" aria-pressed={voiceSource === "mine"} onClick={() => setVoiceSource("mine")}>我的音色</button>
        {selectedVoice ? <button type="button" onClick={() => { onVoiceChange(undefined); setVoicePicker(false); }}>移除音色</button> : null}
      </div>
      <CharacterVoicePicker name="角色音色" items={voiceSource === "mine" ? savedAudioVoices() : CHARACTER_VOICES}
        selected={selectedVoice?.id} disabled={busy} onSelect={voice => { onVoiceChange(voice); setVoicePicker(false); }} />
    </div> : null}
    <footer className="canvas-square-detail__footer">
      {onFavorite ? <button type="button" className="canvas-square-detail__icon"
        aria-label={favorite ? "取消收藏" : "收藏"} aria-pressed={favorite} onClick={onFavorite}>
        <Star size={16} fill={favorite ? "currentColor" : "none"} />
      </button> : null}
      {role ? <button type="button" className="canvas-square__secondary" onClick={onCreateRole}>创建新角色</button> : null}
      {onEdit ? <button type="button" className="canvas-square__secondary" onClick={onEdit}>
        <Pencil size={14} aria-hidden="true" />{role ? "编辑角色" : "编辑提示词"}
      </button> : null}
      <button type="button" className="canvas-square__primary" disabled={busy} onClick={onUse}>添加到画布</button>
    </footer>
  </SquareModal>;
}

export function CreationSquarePromptForm({ preset, onClose, onSave }: {
  preset: CanvasPromptPreset;
  onClose: () => void;
  onSave: (value: CanvasPromptPreset) => void;
}) {
  const [name, setName] = useState(preset.name);
  const [text, setText] = useState(preset.text);
  const heading = preset.name ? "编辑提示词预设" : "创建提示词预设";
  return <SquareModal label={heading} variant="form" onClose={onClose}>
    <header className="canvas-square-detail__header"><h2>{heading}</h2><ModalClose onClick={onClose} /></header>
    <form className="canvas-square-prompt-form" onSubmit={event => {
      event.preventDefault();
      if (name.trim() && text.trim()) onSave({ ...preset, name: name.trim(), text: text.trim() });
    }}>
      <label>名称<ImeInput autoFocus required maxLength={80} value={name} onValueChange={setName} /></label>
      <label>提示词<ImeTextarea required rows={8} value={text} onValueChange={setText} /></label>
      <footer className="canvas-square-detail__footer">
        <button type="button" className="canvas-square__secondary" onClick={onClose}>取消</button>
        <button type="submit" className="canvas-square__primary" disabled={!name.trim() || !text.trim()}>保存</button>
      </footer>
    </form>
  </SquareModal>;
}
