import { useId, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight, Download, Trash2, X } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput } from "../../components/ImeTextField";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage, generationClient, localBase64AssetClient, refreshMediaUrlWithStagingFallback } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { useRecoveredPreviewUrl } from "./assetPreviewRecovery";
import { LibraryPopover, type LibraryAction, type LibraryItem } from "./CanvasAssetCollectionViews";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { ASSET_KIND_LABELS } from "./workspaceModel";

const createdDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short", hour12: false });

function describePrompt(value: unknown) {
  if (!value || typeof value !== "object" || !("prompt" in value)) return "";
  if (typeof value.prompt === "string") return value.prompt;
  if (!Array.isArray(value.prompt)) return "";
  return value.prompt.map(segment => typeof segment?.text === "string" ? segment.text : "").join("");
}

export function LibraryItemPreview({ item, previous, next, onStep, onClose, onAction, canDelete, showSave, showMetadata }: {
  readonly item: LibraryItem;
  readonly previous: boolean;
  readonly next: boolean;
  readonly onStep: (step: number) => void;
  readonly onClose: () => void;
  readonly onAction: (action: LibraryAction) => void;
  readonly canDelete: boolean;
  readonly showSave: boolean;
  readonly showMetadata: boolean;
}) {
  const titleId = useId();
  const { ref, containerProps } = useModalFocusTrap({ active: true, onEscape: onClose });
  const [failed, setFailed] = useState<string | null>(null);
  const history = item.history;
  const details = useQuery({
    queryKey: ["canvas-library-generation-info", history?.taskId],
    enabled: history != null,
    queryFn: () => generationClient.getProgress(history!.taskId),
    staleTime: 60_000,
    retry: false,
  });
  const asset = item.asset;
  const listed = asset.videoUrl ?? asset.previewUrl;
  const recovered = useRecoveredPreviewUrl(asset, asset.kind, listed);
  const [fresh, setFresh] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const retried = useRef(false);
  const raw = fresh ?? listed ?? recovered.url;
  const url = toMediaProxyUrl(raw, { assetId: asset.id }) ?? null;
  const sourceKey = (url ?? "") + (fresh ? ":refreshed" : "");
  function unavailable() {
    if (asset.source && !retried.current) {
      retried.current = true;
      setRefreshing(true);
      void refreshMediaUrlWithStagingFallback(asset, asset.kind, raw ?? null)
        .then(value => value ? setFresh(value) : setFailed(sourceKey), () => setFailed(sourceKey))
        .finally(() => setRefreshing(false));
    } else setFailed(sourceKey);
  }
  const prompt = describePrompt(details.data?.logicalRequest);
  return createPortal(<div className="canvas-library-overlays" onMouseDown={event => {
    if (event.target === event.currentTarget) onClose();
  }}>
    <section ref={ref} {...containerProps} className="canvas-library-preview" role="dialog" aria-modal="true" aria-labelledby={titleId}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.target instanceof HTMLElement && event.target.closest("video,audio,input,[role=slider]"))) return;
        if ((event.key === "ArrowLeft" && previous) || (event.key === "ArrowRight" && next)) {
          event.preventDefault();
          onStep(event.key === "ArrowLeft" ? -1 : 1);
        }
      }}>
      <div className="canvas-library-preview__stage">
        <button className="canvas-library-preview__previous" type="button" aria-label="上一个" disabled={!previous} onClick={() => onStep(-1)}><ChevronLeft /></button>
        {refreshing || !recovered.settled ? <p role="status">正在读取预览…</p> : url == null || failed === sourceKey ? <p role="status">当前资产无法预览</p> :
          asset.kind === "video" ? <video key={sourceKey} src={url} controls playsInline onError={unavailable} /> :
            asset.kind === "audio" ? <div className="canvas-library-preview__audio">
              <LibTVMediaIcon name="thumbnail-audio" size={72} />
              <audio key={sourceKey} src={url} controls preload="metadata" onError={unavailable} />
            </div> : <img key={sourceKey} src={url} alt={asset.name} onError={unavailable} />}
        <button className="canvas-library-preview__next" type="button" aria-label="下一个" disabled={!next} onClick={() => onStep(1)}><ChevronRight /></button>
      </div>
      <aside className="canvas-library-preview__info">
        <header><h2 id={titleId}>{ASSET_KIND_LABELS[asset.kind]}</h2>
          <button type="button" aria-label="关闭" onClick={onClose}><X size={18} /></button>
        </header>
        <strong>{asset.name}</strong>
        <dl>
          <div><dt>来源</dt><dd>{details.data?.summary.providerDisplayNameSnapshot || asset.providerDisplayName || "本机"}</dd></div>
          {item.createdAt ? <div><dt>创建于</dt><dd>{createdDate.format(item.createdAt)}</dd></div> : null}
        </dl>
        {history ? <div className="canvas-library-preview__generation">
          <h3>生成信息</h3>
          {details.isPending ? <p>正在读取…</p> : details.isError ? <p>{backendErrorMessage(details.error)}</p> : <>
            {details.data?.summary.remoteModelIdSnapshot ? <p>{details.data.summary.remoteModelIdSnapshot}</p> : null}
            {prompt ? <p>{prompt}</p> : null}
          </>}
        </div> : null}
        <footer>
          <button type="button" onClick={() => onAction("place")}>添加到画布</button>
          {history ? <button type="button" onClick={() => onAction("edit")}>去画布编辑</button> : null}
          {canDelete ? <button type="button" aria-label="删除" data-tooltip="删除" onClick={() => onAction("delete")}><Trash2 size={16} /></button> : null}
          <button type="button" aria-label="下载" data-tooltip="下载" onClick={() => onAction("download")}><Download size={16} /></button>
          {showSave ? <button type="button" data-primary onClick={() => onAction("save")}>保存到资产</button> : null}
          {showMetadata ? <button type="button" data-primary onClick={() => onAction("metadata")}>编辑资产</button> : null}
        </footer>
      </aside>
    </section>
  </div>, document.body);
}

function LibraryFormShell({ title, busy, onClose, children }: {
  readonly title: string;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const id = useId();
  const { ref, containerProps } = useModalFocusTrap({ active: true, onEscape: () => { if (!busy) onClose(); } });
  return createPortal(<div className="canvas-library-overlays canvas-library-overlays--form" onMouseDown={event => {
    if (!busy && event.target === event.currentTarget) onClose();
  }}>
    <section ref={ref} {...containerProps} className="canvas-library-form" role="dialog" aria-modal="true" aria-labelledby={id}>
      <header><h2 id={id}>{title}</h2><button type="button" aria-label="关闭" disabled={busy} onClick={onClose}><X size={18} /></button></header>
      {children}
    </section>
  </div>, document.body);
}

export interface LibraryAssetMetadata {
  readonly name: string;
  readonly groupId: string | null;
  readonly tags: readonly string[];
}

export function LibraryMetadataForm({ item, editing, groups, tags, onClose, onSubmit }: {
  readonly item: LibraryItem;
  readonly editing: boolean;
  readonly groups: readonly { readonly id: string; readonly name: string }[];
  readonly tags: readonly string[];
  readonly onClose: () => void;
  readonly onSubmit: (value: LibraryAssetMetadata) => Promise<void>;
}) {
  const [name, setName] = useState(() => item.asset.name.slice(0, 50));
  const [groupId, setGroupId] = useState(editing ? item.asset.groupId ?? "" : "");
  const [selected, setSelected] = useState<readonly string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const cloud = editing && item.asset.providerConnectionId != null;
  const existingTags = useQuery({
    queryKey: ["canvas-library-item-tags", item.asset.id],
    enabled: editing && !cloud,
    queryFn: () => localBase64AssetClient.listTags(item.asset.id),
    retry: false,
  });
  const checked = selected ?? existingTags.data ?? [];
  const disabled = busy || !name.trim() || (editing && !cloud && !existingTags.isSuccess);
  const cover = item.asset.kind === "image" ? item.asset.previewUrl : item.asset.coverUrl;
  const thumbnail = toMediaProxyUrl(cover, { assetId: item.asset.id });
  return <LibraryFormShell title={editing ? "编辑资产" : "保存资产"} busy={busy} onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault();
      if (disabled) return;
      setBusy(true);
      setError(null);
      void onSubmit({ name: name.trim(), groupId: groupId || null, tags: checked }).then(onClose, setError).finally(() => setBusy(false));
    }}>
      <div className="canvas-library-form__item">
        {thumbnail ? <img src={thumbnail} alt="" /> : <LibTVMediaIcon name={item.asset.kind === "audio" ? "thumbnail-audio" : "library-q4-history"} size={30} />}
        <span>{item.asset.name}</span>
      </div>
      <label>资产名称 *
        <ImeInput value={name} maxLength={50} required placeholder="输入素材名称" onValueChange={setName} />
        <small>{name.length}/50</small>
      </label>
      {!cloud && <>
      <label>保存位置</label>
      <CanvasSelect ariaLabel="保存位置" value={groupId}
        options={[{ value: "", label: "根文件夹" }, ...groups.map(group => ({ value: group.id, label: group.name }))]}
        menuClassName="canvas-panel-menu" onChange={setGroupId} />
      <label>设置标签</label>
      <LibraryPopover label="设置标签" className="canvas-library-form__tags" role="dialog" align="start"
        trigger={checked.length ? checked.join("、") : "请选择标签"}>
        {() => tags.map(tag => <label key={tag} className="canvas-library-popover__tag">
          <input type="checkbox" checked={checked.includes(tag)}
            onChange={() => setSelected(checked.includes(tag) ? checked.filter(value => value !== tag) : [...checked, tag])} />{tag}
        </label>)}
      </LibraryPopover>
      </>}
      {existingTags.isError || error != null ? <ErrorAlert label="资产信息保存失败" error={error ?? existingTags.error} /> : null}
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button><button data-primary disabled={disabled}>保存</button></footer>
    </form>
  </LibraryFormShell>;
}

export function LibraryNameForm({ folder, onClose, onSubmit }: {
  readonly folder: boolean;
  readonly onClose: () => void;
  readonly onSubmit: (name: string) => Promise<void>;
}) {
  const title = folder ? "新建文件夹" : "新建标签";
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return <LibraryFormShell title={title} busy={busy} onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!name.trim() || busy) return;
      setBusy(true);
      setError(null);
      void onSubmit(name.trim()).then(onClose, setError).finally(() => setBusy(false));
    }}>
      <label>{folder ? "文件夹名称" : "标签名称"}
        <ImeInput value={name} onValueChange={setName} required maxLength={50} placeholder={folder ? "输入文件夹名称" : "输入标签名称"} />
      </label>
      {error != null ? <ErrorAlert label={title + "失败"} error={error} /> : null}
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button data-primary disabled={!name.trim() || busy}>确定</button></footer>
    </form>
  </LibraryFormShell>;
}

export function LibraryDeleteForm({ title, description, onClose, onConfirm }: {
  readonly title: string;
  readonly description: string;
  readonly onClose: () => void;
  readonly onConfirm: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return <LibraryFormShell title={title} busy={busy} onClose={onClose}>
    <form onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      setBusy(true);
      void onConfirm().then(onClose, setError).finally(() => setBusy(false));
    }}>
      <p>{description}</p>
      {error != null ? <ErrorAlert label="删除失败" error={error} /> : null}
      <footer><button type="button" disabled={busy} onClick={onClose}>取消</button><button data-danger disabled={busy}>删除</button></footer>
    </form>
  </LibraryFormShell>;
}
