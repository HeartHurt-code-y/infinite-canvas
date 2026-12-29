import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { ImageLightbox } from "../../components/ImageLightbox";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage, liblibHistoryClient, listCanvasHistoryMedia, removeCanvasHistoryMedia, toMediaSrc,
  type CanvasHistoryMediaItem, type LiblibHistoryMediaItem, type LiblibHistorySource, type MediaLibraryKind } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { VideoMiddleFrame } from "./VideoMiddleFrame";
import "./CanvasHistoryPicker.css";

const SOURCES = [
  { id: "local", label: "本机历史" },
  { id: "lib-generator", label: "Lib生成器" },
  { id: "webui", label: "WebUI" },
  { id: "comfyui", label: "ComfyUI" },
  { id: "ai-app", label: "AI应用" },
] as const satisfies readonly { id: "local" | LiblibHistorySource; label: string }[];
const TYPES = { image: "图片", video: "视频", audio: "音频" } as const;
const PAGE_SIZES = [15, 30, 45, 60] as const;
const MAX_SELECTION = 10;
export type CanvasHistorySelection =
  | ({ readonly source: "local"; readonly mediaType: MediaLibraryKind } & CanvasHistoryMediaItem)
  | ({ readonly source: LiblibHistorySource } & LiblibHistoryMediaItem);
const itemId = (item: CanvasHistorySelection) =>
  item.source === "local" ? item.taskId + ":" + item.resultIndex : item.source + ":" + item.id + ":" + item.mediaType;
const itemName = (item: CanvasHistorySelection) => item.source === "local"
  ? item.displayName ?? item.finalPath.split(/[\\/]/).pop() ?? item.finalPath
  : item.name;
const itemSrc = (item: CanvasHistorySelection) => item.source === "local" ? toMediaSrc(item.finalPath) : item.url;

function HistoryMediaTile({ item, selected, onToggle, onPreview, onDelete }: {
  readonly item: CanvasHistorySelection;
  readonly selected: boolean;
  readonly onToggle: () => void;
  readonly onPreview: () => void;
  readonly onDelete: () => void;
}) {
  const src = itemSrc(item);
  const kind = item.mediaType;
  const cover = item.source === "local" ? null : item.thumbnailUrl;
  const [failed, setFailed] = useState(false);
  const [coverFailed, setCoverFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const name = itemName(item);
  return <article className="canvas-history-picker__tile"
    onPointerEnter={event => { if (event.pointerType === "mouse") setPlaying(true); }}
    onPointerLeave={() => setPlaying(false)}>
    <button type="button" className="canvas-history-picker__select-tile" aria-label={name}
      aria-pressed={selected} onClick={onToggle}>
      {kind === "audio" ? <LibTVMediaIcon name="thumbnail-audio" size={36} /> :
        kind === "image" ? failed ? <span>暂无预览</span> :
          <img src={cover && !coverFailed ? cover : src} alt="" loading="lazy" draggable={false}
            onError={() => cover && !coverFailed ? setCoverFailed(true) : setFailed(true)} /> :
          playing ? <video src={src} muted autoPlay loop playsInline aria-hidden="true" /> :
            cover && !failed ? <img src={cover} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} /> :
            <VideoMiddleFrame src={src} objectFit="cover" eager placeholder={<Icon name="video-camera" size="xl" />} />}
      <span className="canvas-history-picker__check" aria-hidden="true">
        {selected && <Icon name="check" size="xs" />}
      </span>
    </button>
    <div className="canvas-history-picker__tile-actions">
      <button type="button" className="canvas-history-picker__preview" aria-label={"删除 " + name}
        onClick={onDelete}><LibTVMediaIcon name="trash" size={14} /></button>
      <button type="button" className="canvas-history-picker__preview" aria-label={"预览 " + name}
        onClick={onPreview}><LibTVMediaIcon name="broad-picture" size={14} /></button>
    </div>
  </article>;
}

function HistoryAccount({ onChanged }: { readonly onChanged: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  return <form className="canvas-history-picker__account" onSubmit={event => {
    event.preventDefault();
    if (pending) return;
    const field = event.currentTarget.elements.namedItem("session");
    if (!(field instanceof HTMLInputElement) || !field.value.trim()) return;
    const token = field.value.trim();
    field.value = "";
    setPending(true);
    setError("");
    void liblibHistoryClient.connect(token).then(onChanged, cause => setError(backendErrorMessage(cause)))
      .finally(() => setPending(false));
  }}>
    <label>LiblibAI 会话令牌 <input name="session" type="password" required autoComplete="off" spellCheck={false}
      placeholder="输入账户会话令牌" disabled={pending} /></label>
    <button type="submit" disabled={pending}>连接账户</button>
    {error && <p role="alert">{error}</p>}
  </form>;
}

function HistoryPlayback({ item, onClose }: {
  readonly item: CanvasHistorySelection;
  readonly onClose: () => void;
}) {
  const trap = useModalFocusTrap({ active: true, onEscape: onClose });
  const [failed, setFailed] = useState(false);
  const name = itemName(item);
  const src = itemSrc(item);
  return createPortal(<div className="canvas-history-picker__playback-backdrop" onClick={onClose}>
    <section className="canvas-history-picker__playback" role="dialog" aria-modal="true"
      aria-label={name} ref={trap.ref} {...trap.containerProps} onClick={event => event.stopPropagation()}>
      <header><span>{name}</span><button type="button" aria-label="关闭预览" onClick={onClose}><Icon name="x" size="md" /></button></header>
      {failed ? <p role="alert">无法播放媒体，请确认文件仍可读取。</p> : item.mediaType === "audio"
        ? <audio src={src} controls autoPlay onError={() => setFailed(true)} />
        : <video src={src} controls autoPlay playsInline onError={() => setFailed(true)} />}
    </section>
  </div>, document.body);
}

function HistoryDeleteDialog({ onCancel, onDelete }: {
  readonly onCancel: () => void;
  readonly onDelete: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const close = () => { if (!lock.current) onCancel(); };
  const trap = useModalFocusTrap({ active: true, onEscape: close });
  const remove = async () => {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    try {
      await onDelete();
      onCancel();
    } catch (error) {
      toast.error("删除失败", { description: backendErrorMessage(error) });
    } finally {
      lock.current = false;
      setPending(false);
    }
  };
  return createPortal(<div className="canvas-history-picker__playback-backdrop"
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="canvas-history-picker__confirmation" ref={trap.ref} {...trap.containerProps}
      role="alertdialog" aria-modal="true" aria-label="删除记录">
      <h2>删除记录</h2>
      <p>确认从生成历史选择器删除这条记录吗？已添加到画布的素材会保留。</p>
      <footer>
        <button type="button" disabled={pending} onClick={close}>取消</button>
        <button type="button" disabled={pending} onClick={() => { void remove(); }}>删除</button>
      </footer>
    </section>
  </div>, document.body);
}

function pagination(current: number, total: number): (number | "before" | "after")[] {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  if (current <= 4) return [1, 2, 3, 4, 5, "after", total];
  if (current >= total - 3) return [1, "before", total - 4, total - 3, total - 2, total - 1, total];
  return [1, "before", current - 1, current, current + 1, "after", total];
}

export function CanvasHistoryPicker({ onClose, onConfirm, returnFocusRef }: {
  readonly onClose: () => void;
  readonly onConfirm: (items: readonly CanvasHistorySelection[]) => Promise<boolean>;
  readonly returnFocusRef: RefObject<HTMLElement | null>;
}) {
  const titleId = useId();
  const [source, setSource] = useState<(typeof SOURCES)[number]["id"]>("local");
  const [kind, setKind] = useState<MediaLibraryKind>("image");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(PAGE_SIZES[0]);
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<readonly CanvasHistorySelection[]>([]);
  const [preview, setPreview] = useState<CanvasHistorySelection | null>(null);
  const [deleting, setDeleting] = useState<Extract<CanvasHistorySelection, { source: "local" }> | null>(null);
  const [busy, setBusy] = useState(false);
  const importing = useRef(false);
  const [knownTotal, setKnownTotal] = useState(0);
  const [request, setRequest] = useState<{
    readonly key: string;
    readonly items: readonly CanvasHistorySelection[];
    readonly requiresLogin?: boolean;
    readonly error?: string;
  }>();
  const key = [source, kind, page, pageSize, revision].join(":");
  const current = request?.key === key ? request : null;
  const items = current?.items ?? [];
  const pages = Math.max(1, Math.ceil(knownTotal / pageSize));
  const close = () => { if (!importing.current) onClose(); };
  const trap = useModalFocusTrap({ active: true, onEscape: close, returnFocusRef });

  useEffect(() => {
    let alive = true;
    const load = source === "local"
      ? listCanvasHistoryMedia(kind, page, pageSize).then(result => ({
        total: result.total, requiresLogin: false,
        items: result.items.map(item => ({ ...item, source: "local" as const, mediaType: kind })),
      }))
      : liblibHistoryClient.list(source, kind, page, pageSize).then(result => ({
        ...result, items: result.items.map(item => ({ ...item, source })),
      }));
    void load.then(result => {
      if (!alive) return;
      setKnownTotal(result.total);
      const lastPage = Math.max(1, Math.ceil(result.total / pageSize));
      if (page > lastPage) setPage(lastPage);
      else setRequest({ key, ...result });
    }, error => {
      if (alive) setRequest({ key, items: [], error: backendErrorMessage(error) });
    });
    return () => { alive = false; };
  }, [source, kind, page, pageSize, key]);

  const chooseKind = (next: MediaLibraryKind) => {
    if (next === kind) return;
    setKind(next);
    setPage(1);
    setSelected([]);
    setKnownTotal(0);
  };
  const toggleItem = (item: CanvasHistorySelection) => setSelected(previous => {
    const id = itemId(item);
    if (previous.some(entry => itemId(entry) === id)) return previous.filter(entry => itemId(entry) !== id);
    return previous.length < MAX_SELECTION ? [...previous, item] : previous;
  });
  const confirm = async () => {
    if (importing.current || selected.length === 0) return;
    importing.current = true;
    setBusy(true);
    try {
      if (await onConfirm(selected)) onClose();
    } catch (error) {
      toast.error("添加素材失败", { description: backendErrorMessage(error) });
    } finally {
      importing.current = false;
      setBusy(false);
    }
  };

  return createPortal(<div className="canvas-history-picker__backdrop"
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="canvas-history-picker" role="dialog" aria-modal="true"
      aria-labelledby={titleId} aria-busy={busy} ref={trap.ref} {...trap.containerProps}
      onClick={event => event.stopPropagation()}>
      <header className="canvas-history-picker__header">
        <h2 id={titleId}>选择{TYPES[kind]}</h2>
        <button type="button" aria-label="关闭" disabled={busy} onClick={close}><Icon name="x" size="md" /></button>
      </header>
      <div className="canvas-history-picker__divider" />
      <div className="canvas-history-picker__sources">
        <div role="group" aria-label="历史来源">
          {SOURCES.map(({ id, label }) => <button key={id} type="button" aria-pressed={id === source} disabled={busy}
            onClick={() => {
              if (id === source) return;
              setSource(id);
              setKind("image");
              setPage(1);
              setSelected([]);
              setKnownTotal(0);
              setRevision(value => value + 1);
            }}>{label}</button>)}
        </div>
        {source !== "local" && current && !current.requiresLogin && !current.error && <button type="button" disabled={busy}
          onClick={() => {
            void liblibHistoryClient.connect(null).then(() => {
              setSelected([]);
              setKnownTotal(0);
              setPage(1);
              setRevision(value => value + 1);
            }, cause => toast.error("断开账户失败", { description: backendErrorMessage(cause) }));
          }}>断开账户</button>}
        <span aria-live="polite">已选 <b>{selected.length}/{MAX_SELECTION}</b> 张</span>
      </div>
      <div className="canvas-history-picker__types" role="group" aria-label="媒体类型">
        {(Object.keys(TYPES) as MediaLibraryKind[]).filter(type => type !== "audio" || source === "local").map(type =>
          <button key={type} type="button" aria-pressed={kind === type} disabled={busy}
            onClick={() => chooseKind(type)}>{type === "video" && (source === "comfyui" || source === "ai-app") ? "音视频" : TYPES[type]}</button>)}
      </div>
      <div className="canvas-history-picker__body" key={key}>
        {!current ? <p className="canvas-history-picker__status" role="status">加载中…</p>
            : current.requiresLogin ? <div className="canvas-history-picker__status">
              <span>请连接 LiblibAI 账户，或更新已失效的会话</span>
              <HistoryAccount onChanged={() => setRevision(value => value + 1)} />
            </div>
            : current.error ? <div className="canvas-history-picker__status">
              <span role="alert">加载失败：{current.error}</span>
              <button type="button" onClick={() => setRevision(value => value + 1)}>重试</button>
              {source !== "local" && <HistoryAccount onChanged={() => setRevision(value => value + 1)} />}
            </div> : items.length === 0 ? <p className="canvas-history-picker__status">暂无数据</p>
              : <div className="canvas-history-picker__grid" inert={busy}>{items.map(item =>
                <HistoryMediaTile key={itemId(item)} item={item}
                  selected={selected.some(entry => itemId(entry) === itemId(item))}
                  onToggle={() => toggleItem(item)} onPreview={() => setPreview(item)}
                  onDelete={() => item.source === "local" ? setDeleting(item) : toast.error("当前记录不支持删除")} />)}</div>}
      </div>
      <footer className="canvas-history-picker__footer">
        <div className="canvas-history-picker__pagination">
          {knownTotal > 0 && <>
            <nav aria-label="历史分页">
              <button type="button" disabled={page <= 1 || busy} aria-label="上一页"
                onClick={() => setPage(page - 1)}><Icon name="caret-left" size="xs" /></button>
              {pagination(page, pages).map(value => typeof value === "number"
                ? <button key={value} type="button" disabled={busy} aria-current={page === value ? "page" : undefined}
                  onClick={() => setPage(value)}>{value}</button>
                : <span key={value} aria-hidden="true">…</span>)}
              <button type="button" disabled={page >= pages || busy} aria-label="下一页"
                onClick={() => setPage(page + 1)}><Icon name="caret-right" size="xs" /></button>
            </nav>
            <select aria-label="每页条数" value={pageSize} disabled={busy} onChange={event => {
              setPageSize(Number(event.currentTarget.value));
              setPage(1);
            }}>{PAGE_SIZES.map(size => <option key={size} value={size}>{size}条/页</option>)}</select>
            <form onSubmit={event => {
              event.preventDefault();
              const input = event.currentTarget.elements.namedItem("page");
              if (!(input instanceof HTMLInputElement)) return;
              const next = Number(input.value);
              if (Number.isInteger(next) && next >= 1 && next <= pages) setPage(next);
              input.value = "";
            }}>
              <label>跳至 <input name="page" aria-label="跳至页码" inputMode="numeric" disabled={busy} /> 页</label>
            </form>
          </>}
        </div>
        <button type="button" className="canvas-history-picker__confirm"
          disabled={busy || selected.length === 0} onClick={() => { void confirm(); }}>{busy ? "添加中…" : "确定"}</button>
      </footer>
    </section>
    {preview && (preview.mediaType === "image" ? <ImageLightbox initialItemId={itemId(preview)}
      items={items.map(item => ({ id: itemId(item), src: itemSrc(item), name: itemName(item) }))}
      onClose={() => setPreview(null)} /> : <HistoryPlayback key={itemId(preview)} item={preview} onClose={() => setPreview(null)} />)}
    {deleting && <HistoryDeleteDialog onCancel={() => setDeleting(null)} onDelete={async () => {
      await removeCanvasHistoryMedia(deleting.taskId, deleting.resultIndex);
      setSelected(previous => previous.filter(item => itemId(item) !== itemId(deleting)));
      setRevision(value => value + 1);
      toast.success("已删除记录");
    }} />}
  </div>, document.body);
}
