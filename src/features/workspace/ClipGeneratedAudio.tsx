import { useEffect, useRef, useState, type ReactNode } from "react";
import { AudioLines, Ellipsis, Maximize2, Pause, Play, X } from "lucide-react";
import { toMediaSrc } from "../../lib/backend";

export interface GeneratedAudioAsset {
  path: string;
  name: string;
  seconds: number;
  description?: string;
  model?: "seedAudio";
  sampleRate?: number;
  autoAt?: number;
}

export interface TimelineAddon {
  button: ReactNode;
  panel: ReactNode;
  assets: readonly GeneratedAudioAsset[];
  pending?: { offset: number; error?: string } | undefined;
  onPosition: (position: number) => void;
  onPlaced: (path: string) => void;
  onRename: (path: string, name: string) => void;
  onEditPrompt: (path: string, description: string) => void;
  onRegenerate: (path: string, offset: number) => void;
  onRemove: (path: string) => void;
  onRetry: () => void;
  onDismiss: () => void;
}

function AudioDialog({ label, children, onClose, fullscreen = false }: {
  label: string; children: ReactNode; onClose: () => void; fullscreen?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} aria-label={label} className="drama-generated-audio-dialog" data-fullscreen={fullscreen || undefined}
    onCancel={event => { event.preventDefault(); onClose(); }} onKeyDown={event => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault(); event.stopPropagation(); onClose();
    }}><header><strong>{label}</strong><button type="button" aria-label="关闭" onClick={onClose}><X size={16} /></button></header>{children}</dialog>;
}

export function GeneratedAudioCard({ asset, added, disabled, onAdd, onRename, onDownload, onRemove, onError, playing, onPlay }: {
  asset: GeneratedAudioAsset; added: boolean; disabled: boolean; playing: boolean; onPlay: (value: boolean) => void;
  onAdd: () => void; onRename: (name: string) => void; onDownload: () => void; onRemove: () => void; onError: (error: unknown) => void;
}) {
  const player = useRef<HTMLAudioElement>(null);
  const [name, setName] = useState<string>();
  const [remove, setRemove] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => { if (!playing) player.current?.pause(); }, [playing]);
  return <article className="drama-generated-audio-card" aria-label={`音频素材 ${asset.name}`}>
    <audio ref={player} preload="none" src={toMediaSrc(asset.path)} onEnded={() => onPlay(false)} />
    <button className="drama-generated-audio-card__listen" type="button" aria-label={playing ? "暂停音频" : "播放音频"} onClick={() => {
      const audio = player.current;
      if (!audio) return;
      if (playing) { onPlay(false); return; }
      onPlay(true);
      void audio.play().catch((error: unknown) => { onPlay(false); onError(error); });
    }}>{playing ? <Pause size={14} /> : <Play size={14} />}</button>
    <button className="drama-generated-audio-card__add" type="button" aria-label={`将${asset.name}添加到时间线`} disabled={disabled} onClick={onAdd}>
      <span title={asset.name}>{asset.name}</span><small>{added ? "已添加" : `${asset.seconds.toFixed(2)} 秒`}</small>
    </button>
    <div className="drama-generated-audio-card__actions">
      <button type="button" aria-label={`更多 ${asset.name}`} aria-expanded={menuOpen} onClick={() => setMenuOpen(!menuOpen)}><Ellipsis size={16} /></button>
      {menuOpen ? <div className="drama-generated-audio-card__menu" aria-label="音频操作">
        <button type="button" onClick={() => { setMenuOpen(false); setName(asset.name); }}>重命名</button>
        <button type="button" onClick={() => { setMenuOpen(false); onDownload(); }}>下载</button>
        <button type="button" disabled={disabled} onClick={() => { setMenuOpen(false); setRemove(true); }}>删除</button>
      </div> : null}
    </div>
    {name !== undefined ? <AudioDialog label="重命名" onClose={() => setName(undefined)}><form onSubmit={event => {
      event.preventDefault(); if (!name.trim()) return; onRename(name.trim()); setName(undefined);
    }}><label>资产名称<input autoFocus maxLength={100} value={name} onChange={event => setName(event.target.value)} /></label>
      <footer><button type="button" onClick={() => setName(undefined)}>取消</button><button type="submit" disabled={!name.trim()}>保存</button></footer></form></AudioDialog> : null}
    {remove ? <AudioDialog label="删除音频素材" onClose={() => setRemove(false)}><p>从本集资产库和时间线移除「{asset.name}」。</p>
      <footer><button type="button" onClick={() => setRemove(false)}>取消</button><button type="button" onClick={() => { onRemove(); setRemove(false); }}>删除</button></footer></AudioDialog> : null}
  </article>;
}

export function GeneratedAudioInspector({ asset, settings, canRegenerate, onEdit, onRegenerate }: {
  asset: GeneratedAudioAsset; settings: ReactNode; canRegenerate: boolean; onEdit: (value: string) => void; onRegenerate: () => void;
}) {
  const [tab, setTab] = useState<"info" | "settings">("info");
  const [draft, setDraft] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const text = draft ?? asset.description ?? "";
  function save() { if (draft !== undefined) onEdit(draft.trim()); setDraft(undefined); setExpanded(false); }
  const editor = <textarea aria-label="生成提示词" maxLength={2000} value={text} onChange={event => setDraft(event.target.value)} />;
  return <section className="drama-generated-audio-inspector" aria-label="片段编辑">
    <div role="tablist" aria-label="片段编辑"><button type="button" role="tab" aria-selected={tab === "info"} onClick={() => setTab("info")}>生成信息</button>
      <button type="button" role="tab" aria-selected={tab === "settings"} onClick={() => setTab("settings")}>片段设置</button></div>
    {tab === "info" ? <div role="tabpanel" aria-label="生成信息">
      <div className="drama-generated-audio-inspector__model"><AudioLines size={14} />{asset.model === "seedAudio" ? "SeedAudio 1.0" : "标准生成"}
        {asset.sampleRate ? <small>{asset.sampleRate / 1000}kHz</small> : null}
        <button type="button" aria-label="全屏编辑" onClick={() => setExpanded(true)}><Maximize2 size={14} /></button></div>
      {draft === undefined ? <p>{asset.description || "暂无生成提示词"}</p> : editor}
      {draft === undefined ? <footer><button type="button" onClick={() => setDraft(text)}>编辑</button>
        <button type="button" disabled={!canRegenerate || !text.trim()} onClick={onRegenerate}>重新生成</button></footer>
        : <footer><button type="button" onClick={save}>完成</button></footer>}
    </div> : <div role="tabpanel" aria-label="片段设置">{settings}</div>}
    {expanded ? <AudioDialog label="全屏编辑" fullscreen onClose={() => setExpanded(false)}>{editor}
      <footer><button type="button" onClick={() => setExpanded(false)}>返回</button><button type="button" onClick={save}>完成</button></footer></AudioDialog> : null}
  </section>;
}
