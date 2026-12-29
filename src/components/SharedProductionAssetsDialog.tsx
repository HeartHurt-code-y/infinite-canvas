import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { AudioLines, Film, Image, MapPin, Package, UserRound, X } from "lucide-react";
import { backendErrorMessage } from "../lib/backend";
import { toMediaProxyUrl } from "../lib/mediaProxy";
import {
  getSharedProductionAsset, listSharedProductionAssets, saveSharedProductionAsset, sharedProductionAssetLabels,
  type SharedProductionAsset, type SharedProductionAssetDraft, type SharedProductionAssetKind,
} from "../lib/sharedProductionAssets";
import { useEscapeHandler } from "./escapeArbiter";
import "./SharedProductionAssetsDialog.css";

const kinds = Object.keys(sharedProductionAssetLabels) as SharedProductionAssetKind[];
const typeIcons = { image: Image, video: Film, audio: AudioLines };

function AssetDialog({ title, close, busy, children }: {
  title: string;
  close: () => void;
  busy: boolean;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => { dialog.current?.showModal(); }, []);
  const dismiss = () => { if (!busy) { dialog.current?.close(); close(); } };
  useEscapeHandler({ canHandle: () => dialog.current?.open === true, handle: dismiss });
  return <dialog ref={dialog} className="shared-production-assets" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); dismiss(); }}>
    <header><h2 id={titleId}>{title}</h2>
      <button type="button" aria-label="关闭" data-tooltip="关闭" disabled={busy} onClick={dismiss}><X size={18} /></button>
    </header>
    {children}
  </dialog>;
}

function AssetThumbnail({ asset }: { asset: SharedProductionAsset }) {
  const media = asset.media;
  const type = media?.target.mediaType;
  const image = type === "image" && media?.previewUrl
    ? toMediaProxyUrl(media.previewUrl, media.target.kind === "asset" ? {
      assetId: media.target.assetId,
    } : undefined) : null;
  const Glyph = type ? typeIcons[type] : asset.kind === "character" ? UserRound : asset.kind === "scene" ? MapPin : Package;
  return <span className="shared-production-assets__thumbnail">
    <Glyph size={22} aria-hidden="true" />
    {image ? <img src={image} alt="" loading="lazy" draggable={false} onError={event => { event.currentTarget.hidden = true; }} /> : null}
  </span>;
}

export function SharedProductionAssetPicker({ action, accepts, onUse, onClose }: {
  action: string;
  accepts?: (asset: SharedProductionAsset) => boolean;
  onUse: (asset: SharedProductionAsset) => Promise<void> | void;
  onClose: () => void;
}) {
  const [assets, setAssets] = useState<SharedProductionAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [issue, setIssue] = useState("");
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<SharedProductionAssetKind | "all">("all");
  const [using, setUsing] = useState(false);
  const usingRef = useRef(false);

  useEffect(() => {
    let active = true;
    void listSharedProductionAssets()
      .then(items => { if (active) setAssets(items); })
      .catch(error => { if (active) setIssue(backendErrorMessage(error)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  const available = accepts ? assets.filter(accepts) : assets;
  const needle = query.trim().toLocaleLowerCase();
  const visible = available.filter(asset => (kind === "all" || asset.kind === kind) &&
    (asset.name + "\n" + asset.description).toLocaleLowerCase().includes(needle));
  async function useAsset(asset: SharedProductionAsset) {
    if (usingRef.current) return;
    usingRef.current = true;
    setUsing(true);
    setIssue("");
    try {
      await onUse(asset);
      onClose();
    } catch (error) {
      setIssue(backendErrorMessage(error));
      setUsing(false);
      usingRef.current = false;
    }
  }

  return <AssetDialog title="共享资产" close={onClose} busy={using}>
    <input type="search" aria-label="搜索共享资产" placeholder="搜索名称或设定" autoFocus
      value={query} onChange={event => setQuery(event.currentTarget.value)} />
    <div className="shared-production-assets__filters" role="group" aria-label="共享资产类型">
      <button type="button" aria-pressed={kind === "all"} onClick={() => setKind("all")}>全部</button>
      {kinds.map(value => <button type="button" key={value} aria-pressed={kind === value}
        onClick={() => setKind(value)}>{sharedProductionAssetLabels[value]}</button>)}
    </div>
    {issue ? <p role="alert">{issue}</p> : null}
    {loading ? <p role="status">正在读取共享资产…</p> : null}
    {!loading && !issue && !visible.length ? <p role="status">{available.length ? "没有符合条件的资产。"
      : "暂无可用资产。在短剧资产卡或画布节点上可以加入共享资产。"}</p> : null}
    <ul className="shared-production-assets__list">
      {visible.map(asset => <li key={asset.id}>
        <AssetThumbnail asset={asset} />
        <div><small>{sharedProductionAssetLabels[asset.kind]}</small><strong>{asset.name}</strong>
          {asset.description ? <p>{asset.description}</p> : null}
        </div>
        <button type="button" aria-label={action + " " + asset.name} disabled={using}
          onClick={() => void useAsset(asset)}>{action}</button>
      </li>)}
    </ul>
  </AssetDialog>;
}

export function ShareProductionAssetDialog({ draft, onSaved, onClose }: {
  draft: SharedProductionAssetDraft;
  onSaved: (asset: SharedProductionAsset) => void;
  onClose: () => void;
}) {
  const [kind, setKind] = useState(draft.kind);
  const [name, setName] = useState(draft.name);
  const [description, setDescription] = useState(draft.description);
  const [issue, setIssue] = useState("");
  const [stored, setStored] = useState<SharedProductionAsset>();
  const [loading, setLoading] = useState(Boolean(draft.sharedId));
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const media = draft.media ?? stored?.media;
  const allowed = media && media.target.mediaType !== "image" ? ["media"] as const :
    kinds.filter(value => value !== "media" || media != null);

  useEffect(() => {
    if (!draft.sharedId) return;
    let active = true;
    void getSharedProductionAsset(draft.sharedId).then(asset => {
      if (!active || !asset) return;
      setStored(asset);
      setName(asset.name);
      setDescription(draft.description || asset.description);
    }).catch(error => { if (active) setIssue(backendErrorMessage(error)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [draft.description, draft.sharedId]);

  async function save() {
    if (busyRef.current || loading) return;
    busyRef.current = true;
    setBusy(true);
    setIssue("");
    try {
      const asset = await saveSharedProductionAsset({ ...draft, kind, name, description, media });
      onSaved(asset);
      onClose();
    } catch (error) {
      setIssue(backendErrorMessage(error));
      setBusy(false);
      busyRef.current = false;
    }
  }

  return <AssetDialog title="加入共享资产" busy={busy} close={onClose}>
    <form className="shared-production-assets__edit" onSubmit={event => { event.preventDefault(); void save(); }}>
      <fieldset disabled={busy || loading}>
        <legend>资产类型</legend>
        <div className="shared-production-assets__filters">
          {allowed.map(value => <button type="button" key={value} aria-pressed={kind === value}
            onClick={() => setKind(value)}>{sharedProductionAssetLabels[value]}</button>)}
        </div>
      </fieldset>
      <label>名称<input aria-label="共享资产名称" value={name} required autoFocus disabled={busy || loading}
        onChange={event => setName(event.currentTarget.value)} /></label>
      <label>设定<textarea aria-label="共享资产设定" value={description} rows={4} disabled={busy || loading}
        onChange={event => setDescription(event.currentTarget.value)} /></label>
      {issue ? <p role="alert">{issue}</p> : null}
      <footer><button type="button" onClick={onClose} disabled={busy}>取消</button>
        <button type="submit" disabled={busy || loading || !name.trim()}>{busy ? "正在保存…" : "保存共享资产"}</button>
      </footer>
    </form>
  </AssetDialog>;
}
