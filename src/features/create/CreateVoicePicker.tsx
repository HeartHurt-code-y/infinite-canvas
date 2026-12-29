import { useEffect, useRef, useState, type RefObject } from "react";
import { Heart, Play, Plus, Volume2 } from "lucide-react";
import { backendErrorMessage, localBase64AssetClient, pickLocalMediaFiles } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { rememberSavedAudioVoice, savedAudioVoices } from "../workspace/CanvasAudioLibrary";
import { CreatePopover } from "./CreateParamControls";
import { CreateSelect } from "./CreateSelect";
import { CREATION_VOICES, type CreationVoice } from "./createSpecialModes";
import { toolMediaSrc } from "./CreateToolPreview";

const FAVORITES_KEY = "create-voice-favorites";
const TABS = ["全部音色", "我的音色", "收藏"] as const;

function savedVoices(): CreationVoice[] {
  return savedAudioVoices().flatMap(item => item.assetId ? [{
    id: item.id, name: item.name, description: "本地音色",
    reference: { kind: "local_base64_asset", assetId: item.assetId, name: item.name, mediaType: "audio",
      ...(item.previewUrl ? { previewUrl: item.previewUrl } : {}) } satisfies CreationVoice["reference"],
  }] : []);
}

function loadFavorites(): readonly string[] {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(items) ? items.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}

export function CreateVoicePicker({ anchorRef, open, inline, voice, onSelect, onClose }: {
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly open: boolean;
  readonly inline: boolean;
  readonly voice: CreationVoice | null;
  readonly onSelect: (voice: CreationVoice) => void;
  readonly onClose: () => void;
}) {
  const [tab, setTab] = useState<typeof TABS[number]>("全部音色");
  const [gender, setGender] = useState("");
  const [age, setAge] = useState("");
  const [language, setLanguage] = useState("");
  const [tone, setTone] = useState("");
  const [mine, setMine] = useState(savedVoices);
  const [favorites, setFavorites] = useState(loadFavorites);
  const [busy, setBusy] = useState(false);
  const preview = useRef<HTMLAudioElement>(null);
  const importing = useRef(false);
  const all = [...CREATION_VOICES, ...mine];
  const items = (tab === "我的音色" ? mine : tab === "收藏" ? all.filter(item => favorites.includes(item.id)) : all)
    .filter(item => (!gender || item.gender === gender) && (!age || item.age === age) &&
      (!language || item.language === language) && (!tone || item.description.includes(tone)));
  useEffect(() => {
    if (!open) preview.current?.pause();
  }, [open]);

  async function importVoice() {
    if (importing.current) return;
    importing.current = true;
    setBusy(true);
    try {
      const [path] = await pickLocalMediaFiles(["audio"], { title: "创建音色", multiple: false });
      if (!path) return;
      const name = path.split(/[\\/]/u).at(-1) ?? "自定义音色";
      rememberSavedAudioVoice(await localBase64AssetClient.importAsset({ localPath: path, name }));
      setMine(savedVoices());
      setTab("我的音色");
    } catch (error) {
      toast.error("无法创建音色", { description: backendErrorMessage(error) });
    } finally {
      importing.current = false;
      setBusy(false);
    }
  }
  return <CreatePopover open={open} anchorRef={anchorRef} minWidth={432} preferAbove={!inline} ariaLabel="音色库"
    className="create-popover create-voice-picker" onClose={onClose}>
    <div className="create-voice-picker__tabs" role="tablist" aria-label="音色来源">
      {TABS.map(item => <button type="button" key={item} role="tab" aria-selected={item === tab}
        onClick={() => { preview.current?.pause(); setTab(item); }}>{item}</button>)}
    </div>
    <div className="create-voice-picker__filters">
      {([
        ["性别", gender, setGender, ["男", "女"]],
        ["年龄", age, setAge, ["青年", "成年", "老年"]],
        ["语言", language, setLanguage, ["普通话"]],
        ["声音特点", tone, setTone, ["温和", "清晰", "明亮", "低沉"]],
      ] as const).map(([label, value, set, values]) =>
        <CreateSelect key={label} ariaLabel={label} value={value} options={[{ value: "", label }, ...values.map(item => ({ value: item, label: item }))]}
          onChange={set} popoverWidth={112} preferAbove={false} />)}
    </div>
    <div className="create-voice-picker__grid">
      {tab !== "收藏" && <button className="create-voice-picker__import" type="button" onClick={() => void importVoice()} disabled={busy}>
        <Plus size={18} />创建音色
      </button>}
      {items.map(item => <div className="create-voice-picker__item" key={item.id}>
        <button className="create-voice-picker__choice" type="button" aria-pressed={voice?.id === item.id}
          data-tooltip={item.description} onClick={() => { onSelect(item); onClose(); }}>
          <Volume2 size={14} />{item.name}
        </button>
        {item.reference && <button type="button" aria-label={`试听${item.name}`} onClick={() => {
          const player = preview.current;
          const path = item.reference ? toolMediaSrc(item.reference) : "";
          if (!player || !path) return;
          player.src = path;
          void player.play().catch(error => toast.error("无法试听音色", { description: backendErrorMessage(error) }));
        }}><Play size={12} /></button>}
        <button type="button" aria-label={`收藏${item.name}`} aria-pressed={favorites.includes(item.id)} onClick={() => {
          const next = favorites.includes(item.id) ? favorites.filter(id => id !== item.id) : [...favorites, item.id];
          setFavorites(next);
          localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
        }}><Heart size={13} fill={favorites.includes(item.id) ? "currentColor" : "none"} /></button>
      </div>)}
      {!items.length && tab === "收藏" && <span role="status">还没有收藏的音色</span>}
    </div>
    <audio ref={preview} hidden />
  </CreatePopover>;
}
