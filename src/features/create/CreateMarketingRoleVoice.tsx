import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CanvasSelect } from "../../components/CanvasSelect";
import { backendErrorMessage, localBase64AssetClient } from "../../lib/backend";
import { rememberSavedAudioVoice, savedAudioVoices } from "../workspace/CanvasAudioLibrary";
import type { CreateReference } from "./useCreateSession";

export type MarketingRoleReference = CreateReference & { readonly marketingRoleId?: string };
type RoleVoices = Record<string, CreateReference>;
const VOICES_KEY = "create-marketing-role-voices";

export function marketingRoleKey(role: MarketingRoleReference): string {
  return role.marketingRoleId ?? JSON.stringify([role.kind, role.providerConnectionId, role.assetId ?? role.path]);
}

export function loadMarketingRoleVoices(): RoleVoices {
  try {
    const value = JSON.parse(localStorage.getItem(VOICES_KEY) ?? "{}");
    return Object.fromEntries(Object.entries(value).filter(([, item]) => {
      const voice = item as Partial<CreateReference> | null;
      return voice?.kind === "local_base64_asset" && voice.mediaType === "audio"
        && typeof voice.assetId === "string" && typeof voice.name === "string";
    })) as RoleVoices;
  } catch {
    return {};
  }
}

export function saveMarketingRoleVoices(voices: RoleVoices) {
  localStorage.setItem(VOICES_KEY, JSON.stringify(voices));
}

export function MarketingRoleVoice({ role, bound, onConfirm }: {
  role: MarketingRoleReference;
  bound?: CreateReference | undefined;
  onConfirm: (voice: CreateReference | undefined) => void;
}) {
  const [library, setLibrary] = useState(savedAudioVoices);
  const [selected, setSelected] = useState(bound?.assetId ?? "");
  const [preview, setPreview] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const importing = useRef(false);
  const voices = library.flatMap(item => item.assetId ? [{ id: item.assetId, name: item.name }] : []);
  if (bound?.assetId && !voices.some(item => item.id === bound.assetId)) {
    voices.unshift({ id: bound.assetId, name: bound.name });
  }

  useEffect(() => {
    if (!selected) return;
    let current = true;
    void localBase64AssetClient.refreshMedia({ assetId: selected, mediaType: "audio" }).then(src => {
      if (current) setPreview(src);
    }).catch(failure => { if (current) setError(backendErrorMessage(failure)); });
    return () => { current = false; };
  }, [selected]);

  function select(id: string) {
    if (id === selected) return;
    setPreview("");
    setError("");
    setSelected(id);
  }

  async function browse() {
    if (importing.current) return;
    importing.current = true;
    setBusy(true);
    setError("");
    try {
      const path = await open({ multiple: false, filters: [{
        name: "角色音色", extensions: ["wav", "mp3", "m4a", "aac", "ogg", "flac"],
      }] });
      if (typeof path !== "string") return;
      const name = path.split(/[\\/]/).at(-1) || "角色音色";
      const voice = await localBase64AssetClient.importAsset({ localPath: path, name });
      rememberSavedAudioVoice(voice);
      setLibrary(savedAudioVoices());
      select(voice.id);
    } catch (failure) {
      setError(backendErrorMessage(failure));
    } finally {
      importing.current = false;
      setBusy(false);
    }
  }

  return <section className="marketing-role-voice" aria-label={`${role.name}的音色`}>
    <div className="marketing-dialog__actions">
      <CanvasSelect ariaLabel="我的音色" menuTitle="我的音色" value={selected} disabled={busy}
        options={[{ value: "", label: "不使用音色参考" }, ...voices.map(item => ({ value: item.id, label: item.name }))]}
        onChange={select} />
      <button type="button" onClick={() => void browse()} disabled={busy}>导入音色</button>
    </div>
    {preview && <audio key={selected} aria-label="试听音色" controls src={preview} preload="metadata"
      onError={() => setError("此音色暂时无法试听。请重新导入音频。")} />}
    {error && <p role="alert" className="marketing-error">{error}</p>}
    <div className="marketing-dialog__actions">
      <button type="button" disabled={busy || Boolean(selected && !preview)} onClick={() => {
        const voice = voices.find(item => item.id === selected);
        onConfirm(voice ? { kind: "local_base64_asset", mediaType: "audio", assetId: voice.id, name: voice.name } : undefined);
      }}>确定</button>
    </div>
  </section>;
}
