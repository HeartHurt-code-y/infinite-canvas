import { useEffect, useRef, useState, type ReactNode } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { MediaExportMenuLayer } from "../../components/MediaExportMenu";
import {
  exportSuccessToastMessage,
  type MediaExportSelection,
} from "../../lib/mediaExport";
import { toast } from "../../lib/toast";
import {
  generationClient, listCanvasHistoryMedia, listCreateVideoHistory, toMediaSrc, type CanvasDocumentSummary,
  type CanvasHistoryMediaItem, type CreateVideoHistoryItem, type MediaLibraryKind,
} from "../../lib/backend";
import { generationResultSavedEventSchema } from "../../lib/backendSchemas";
import { subscribeBackendEvent } from "../../lib/ipc";
import { sendCreateToolResultToCanvas } from "../../lib/createToolCanvasBridge";
import { canvasDocumentRepository } from "../canvas/canvasDocumentRepository";
import { useCreateArchive } from "./createArchive";
import { saveCreateResult } from "./CreateToolResultActions";
import { groupDayLabel } from "./createModel";
import { AGENT_DRAFT_PREFIX, AGENT_PLAN_PREFIX, displayedAgentPlan } from "./createAgentPlan";
import { readMotionStore, type MotionProject } from "./createMotionModel";
import { MARKETING_STUDIO_ID } from "./marketingGeneration";
import { readShortDramaProjects } from "./useShortDrama";
import { useCreateSession, type CreateReference } from "./useCreateSession";
import type { SeedreamSubject } from "./CreateSeedreamSubjects";
import { CreateReferenceImage } from "./CreateReferenceImage";
import { CreateVideoResultStatus, useCreateVideoResult } from "./CreateVideoResult";
import "./CreateCollections.css";

const kinds: readonly { label: string; id: MediaLibraryKind }[] = [
  { label: "图片", id: "image" }, { label: "视频", id: "video" }, { label: "音频", id: "audio" },
];

type HistoryItem = CanvasHistoryMediaItem | CreateVideoHistoryItem;

function CollectionDownloadButton({ path, name, mediaKind, onError }: {
  readonly path: string;
  readonly name: string;
  readonly mediaKind: MediaLibraryKind;
  readonly onError: (error: unknown) => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const supportsMenu = mediaKind === "image" || mediaKind === "video";

  const runSave = (selection?: MediaExportSelection) => {
    if (busy) return;
    setBusy(true);
    void saveCreateResult(path, name, {
      mediaKind,
      ...(selection?.format !== undefined ? { format: selection.format } : {}),
      ...(selection?.gifOptions !== undefined ? { gifOptions: selection.gifOptions } : {}),
    })
      .then(saved => { if (saved) toast.success(exportSuccessToastMessage(saved, mediaKind)); })
      .catch(onError)
      .finally(() => setBusy(false));
  };

  return <>
    <button
      ref={triggerRef}
      type="button"
      disabled={busy}
      aria-haspopup={supportsMenu ? "menu" : undefined}
      aria-expanded={supportsMenu ? open : undefined}
      onClick={() => {
        if (supportsMenu) setOpen(value => !value);
        else runSave();
      }}
    >
      {busy ? "下载中…" : "下载"}
    </button>
    {supportsMenu ? (
      <MediaExportMenuLayer
        open={open && !busy}
        anchorRef={triggerRef}
        mediaKind={mediaKind}
        sourcePath={path}
        variant="create"
        align="start"
        preferAbove={false}
        followAnchor
        onSelect={selection => {
          setOpen(false);
          runSave(selection);
        }}
        onClose={() => setOpen(false)}
      />
    ) : null}
  </>;
}

function CreateHistoryVideo({ item, name, onReference, onViewTask, onError }: {
  readonly item: CreateVideoHistoryItem;
  readonly name: string;
  readonly onReference: (reference: CreateReference) => void;
  readonly onViewTask: () => void;
  readonly onError: (error: unknown) => void;
}) {
  const video = useCreateVideoResult(item);
  return <>
    {video.src ? <video key={video.src} src={video.src} aria-label={name}
      controls preload="metadata" onError={video.onError} />
      : <CreateVideoResultStatus video={video} onPreview={onViewTask} />}
    <h2>{name}</h2>
    {video.localPath ? <div className="create-collection__toolbar">
        <button type="button" onClick={() => onReference({ kind: "local_result", mediaType: "video",
          name, generationTaskId: item.taskId, resultIndex: item.resultIndex,
          ...(video.src ? { previewUrl: video.src } : {}),
        })}>使用为参考</button>
        <CollectionDownloadButton path={video.localPath} name={name} mediaKind="video" onError={onError} />
    </div> : null}
  </>;
}

function CreateGenerationHistory({ onReference, onOpenTaskHistory }: {
  readonly onReference: (reference: CreateReference) => void;
  readonly onOpenTaskHistory: (taskId?: string) => void;
}) {
  const { archive } = useCreateArchive();
  const [kind, setKind] = useState<MediaLibraryKind>("image");
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState(false);
  const [ascending, setAscending] = useState(false);
  const [time, setTime] = useState(0);
  const [documents, setDocuments] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [result, setResult] = useState<{ items: HistoryItem[]; total: number }>();
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  const pageSize = 30;

  useEffect(() => subscribeBackendEvent("generation:result-saved", generationResultSavedEventSchema, () => {
    setRevision(value => value + 1);
  }), []);

  useEffect(() => {
    let current = true;
    const request = kind === "video" ? listCreateVideoHistory(page, pageSize, ascending)
      : listCanvasHistoryMedia(kind, page, pageSize, { oldestFirst: ascending });
    void request.then(value => {
      if (current) { setResult(value); setNow(Date.now()); setError(null); }
    }).catch(failure => { if (current) setError(failure); });
    return () => { current = false; };
  }, [ascending, kind, page, revision]);

  function movePage(nextKind: MediaLibraryKind, nextPage: number) {
    setError(null);
    setResult(undefined);
    setKind(nextKind);
    setPage(nextPage);
  }

  const items = result?.items.filter(item => {
    const id = `${item.taskId}:${item.resultIndex}`;
    return !archive.removedRecords.includes(item.taskId) && !archive.removedResults.includes(id) &&
      (!favorites || archive.favoriteResults.includes(id)) && (!time || item.createdAt >= now - time * 86_400_000) &&
      (item.displayName ?? item.finalPath?.split(/[\\/]/).at(-1) ?? "").toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  }) ?? [];
  const groups = new Map<string, HistoryItem[]>();
  for (const item of items) {
    const label = item.createdAt ? groupDayLabel(item.createdAt, now) : "";
    const list = groups.get(label) ?? [];
    list.push(item);
    groups.set(label, list);
  }
  return <section className="create-collection" data-history="true" aria-label="生成历史">
    <div className="create-collection__toolbar">
      <div role="group" aria-label="作品类型">{kinds.map(item => <button type="button" key={item.id} aria-pressed={!documents && kind === item.id}
        onClick={() => { if (kind !== item.id) movePage(item.id, 1); setDocuments(false); }}>{item.label}</button>)}
        <button type="button" aria-pressed={documents} onClick={() => setDocuments(true)}>文档</button>
      </div>
      {!documents && <>
        <button type="button" aria-pressed={favorites} onClick={() => setFavorites(!favorites)}>只看收藏</button>
        <select aria-label="时间" value={time} onChange={event => setTime(Number(event.currentTarget.value))}>
          <option value={0}>时间</option><option value={7}>最近一周</option><option value={30}>最近一月</option><option value={90}>最近三月</option>
        </select>
        <button type="button" aria-label={ascending ? "按最新排序" : "按最早排序"} onClick={() => {
          movePage(kind, 1);
          setAscending(!ascending);
        }}>
          <Icon name={ascending ? "arrow-up" : "arrow-down"} size="xs" />排序
        </button>
      </>}
      <button type="button" onClick={() => onOpenTaskHistory()}>任务历史</button>
      <label className="create-collection__search"><Icon name="magnifying-glass" size="sm" />
        <input aria-label="搜索当前页作品" placeholder="搜索" value={query} onChange={event => setQuery(event.currentTarget.value)} />
      </label>
    </div>
    {documents ? <CreateTextArchive search={query} /> : <>
    {error != null && <ErrorAlert error={error} />}
    {!result && error == null && <p role="status">正在读取作品…</p>}
    {result && !items.length && <p>当前页没有匹配的本机作品。</p>}
    {[...groups].map(([date, list]) => <section key={date} aria-label={date || "作品"}>
      {date && <h2 className="create-collection__date">{date}</h2>}
      <div className="create-collection__grid">{list.map(item => {
      const name = item.displayName ?? item.finalPath?.split(/[\\/]/).at(-1) ?? "视频产物";
      if ("saveStatus" in item) return <article key={`${item.taskId}:${item.resultIndex}`}>
        <CreateHistoryVideo item={item} name={name} onReference={onReference}
          onViewTask={() => onOpenTaskHistory(item.taskId)} onError={setError} />
      </article>;
      const src = toMediaSrc(item.finalPath);
      return <article key={`${item.taskId}:${item.resultIndex}`}>
        {kind === "image" ? <img src={src} alt={name} loading="lazy" />
          : kind === "video" ? <video src={src} aria-label={name} controls preload="metadata" />
          : <audio src={src} aria-label={name} controls preload="none" />}
        <h2>{name}</h2>
        <div className="create-collection__toolbar">
          <button type="button" onClick={() => onReference({ kind: "local_file", mediaType: kind, name, path: item.finalPath })}>使用为参考</button>
          <CollectionDownloadButton path={item.finalPath} name={name} mediaKind={kind} onError={setError} />
        </div>
      </article>;
      })}</div>
    </section>)}
    {result && result.total > pageSize && <div className="create-collection__toolbar" aria-label="作品分页">
      <button type="button" disabled={page === 1} onClick={() => movePage(kind, page - 1)}>上一页</button>
      <span>第 {page} / {Math.ceil(result.total / pageSize)} 页</span>
      <button type="button" disabled={page * pageSize >= result.total} onClick={() => movePage(kind, page + 1)}>下一页</button>
    </div>}
    </>}
  </section>;
}

function CreateTextArchive({ search }: { readonly search: string }) {
  const [documents, setDocuments] = useState<readonly { id: string; title: string; text: string }[]>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    let active = true;
    void generationClient.list({ statuses: ["succeeded"], limit: 200 }).then(async page => {
      const summaries = page.items.filter(item => item.operation === "text_generation" && item.canvasId !== "create-motion-planning"
        && item.canvasId !== "create-agent-skills" && !item.sourceNodeId.startsWith(AGENT_DRAFT_PREFIX));
      const tasks = await Promise.allSettled(summaries.map(item => generationClient.getProgress(item.id)));
      if (active) setDocuments(tasks.flatMap(item => {
        if (item.status !== "fulfilled") return [];
        const { summary, textOutput } = item.value;
        const raw = textOutput?.optimizedPrompt ?? textOutput?.rawModelOutput ?? null;
        const text = summary.sourceNodeId.startsWith(AGENT_PLAN_PREFIX) ? displayedAgentPlan(raw) : raw;
        return text ? [{ id: summary.id, title: summary.outputName ?? "文本生成", text }] : [];
      }));
    }).catch(failure => { if (active) setError(failure); });
    return () => { active = false; };
  }, []);
  const visible = documents?.filter(item => (item.title + item.text).toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="create-collection__document-list">
    {error != null && <ErrorAlert error={error} />}
    {!visible && error == null && <p role="status">正在读取文档…</p>}
    {visible?.length === 0 && <p>暂无匹配的文档。</p>}
    {visible?.map(item => <details key={item.id}><summary><Icon name="file-text" size="sm" />{item.title}</summary><p>{item.text}</p></details>)}
  </div>;
}

function CreateCanvasLibrary({ onNewCanvas }: { readonly onNewCanvas: () => void }) {
  const [boards, setBoards] = useState<readonly CanvasDocumentSummary[]>();
  const [query, setQuery] = useState("");
  const [error, setError] = useState<unknown>();
  const [opening, setOpening] = useState(false);
  useEffect(() => {
    let current = true;
    void canvasDocumentRepository.list().then(items => {
      if (current) setBoards([...items].sort((left, right) => right.updatedAt - left.updatedAt));
    }).catch(failure => { if (current) setError(failure); });
    return () => { current = false; };
  }, []);
  return <section className="create-collection" aria-label="全部画布">
    <div className="create-collection__toolbar">
      <input aria-label="搜索画布" placeholder="搜索画布" value={query} onChange={event => setQuery(event.currentTarget.value)} />
      <button type="button" onClick={onNewCanvas}>新建画布</button>
    </div>
    {error != null && <ErrorAlert error={error} />}
    {!boards && error == null && <p role="status">正在读取画布…</p>}
    <div className="create-collection__grid">{boards?.filter(board => board.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())).map(board =>
      <button type="button" key={board.id} disabled={opening} className="create-collection__board" onClick={() => {
        setOpening(true);
        setError(null);
        void sendCreateToolResultToCanvas({ kind: "open", canvasId: board.id }).catch(setError).finally(() => setOpening(false));
      }}>
        <Icon name="bounding-box" size="lg" aria-hidden="true" />
        <strong>{board.title}</strong><time>{new Date(board.updatedAt).toLocaleDateString()}</time>
      </button>)}</div>
  </section>;
}

const assetTabs = [
  ["cloud", "云端素材库"], ["history", "生成历史"], ["boards", "画布"], ["shortDrama", "短剧工作室"],
  ["motion", "动效工作室"], ["marketing", "营销工作室"], ["subjects", "主体"],
] as const;
export type CreateAssetTab = typeof assetTabs[number][0];
const subjectTypes = ["全部", "角色", "场景", "道具", "产品", "风格", "其他"];

function CreateSubjectCollection({ subjects, onEdit }: {
  readonly subjects: readonly SeedreamSubject[];
  readonly onEdit: (subject: SeedreamSubject | null) => void;
}) {
  const [type, setType] = useState("全部");
  const visible = subjects.filter(item => type === "全部" || item.category === type);
  return <section className="create-collection" aria-label="主体">
    <div className="create-collection__toolbar" role="group" aria-label="类型">
      {subjectTypes.map(item => <button key={item} type="button" aria-pressed={item === type} onClick={() => setType(item)}>{item}</button>)}
    </div>
    <div className="create-collection__grid create-collection__grid--projects">
      <button type="button" className="create-collection__project" onClick={() => onEdit(null)}>
        <span><Icon name="plus" size="lg" /></span><strong>新建主体</strong>
      </button>
      {visible.map(subject => {
        const cloudReferences = subject.references.filter(reference => reference.kind === "asset");
        return <button type="button" className="create-collection__project" key={subject.id} onClick={() => onEdit(subject)}>
          <span><CreateReferenceImage reference={cloudReferences[0] ?? subject.references[0]} fallback="identification-badge" /></span>
          <strong>{subject.name}</strong>
          <small>{subject.category || "未分类"} · {subject.references.length} 张参考图
            {cloudReferences.length > 0 && ` · ${cloudReferences.length} 张在云端`}</small>
        </button>;
      })}
    </div>
  </section>;
}

function StudioCollection({ studio, onOpen }: {
  readonly studio: "shortDrama" | "motion";
  readonly onOpen: (id?: string) => void;
}) {
  const [motion, setMotion] = useState<readonly MotionProject[]>([]);
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    if (studio !== "motion") return;
    let active = true;
    void readMotionStore().then(data => { if (active) setMotion(data.projects); }).catch(failure => { if (active) setError(failure); });
    return () => { active = false; };
  }, [studio]);
  const items = studio === "motion" ? motion : readShortDramaProjects();
  return <section className="create-collection" aria-label={studio === "shortDrama" ? "短剧作品" : "动效工程"}>
    {error != null && <ErrorAlert error={error} />}
    <div className="create-collection__grid create-collection__grid--projects">
      <button type="button" className="create-collection__project" onClick={() => onOpen()}><span><Icon name="plus" size="lg" /></span><strong>新建{studio === "shortDrama" ? "短剧" : "动效工程"}</strong></button>
      {items.map(item => <button type="button" key={item.id} className="create-collection__project" onClick={() => onOpen(item.id)}>
        <span><Icon name="film-strip" size="xl" /></span><strong>{item.title}</strong>
      </button>)}
    </div>
  </section>;
}

function MarketingCollection({ onOpen, onReference }: {
  readonly onOpen: () => void;
  readonly onReference: (reference: CreateReference) => void;
}) {
  const session = useCreateSession(MARKETING_STUDIO_ID, MARKETING_STUDIO_ID);
  const { archive } = useCreateArchive();
  return <section className="create-collection" aria-label="营销作品">
    <div className="create-collection__grid create-collection__grid--projects">
      <button type="button" className="create-collection__project" onClick={onOpen}><span><Icon name="plus" size="lg" /></span><strong>新建营销作品</strong></button>
      {session.records.filter(record => !archive.removedRecords.includes(record.taskId)).flatMap(record => record.results.flatMap((item, index) => {
        const { finalPath, mediaType } = item;
        if (!finalPath || (mediaType !== "image" && mediaType !== "video") || archive.removedResults.includes(`${record.taskId}:${item.resultIndex}`)) return [];
        const name = record.outputName ?? `${record.modelName} · ${index + 1}`;
        const src = toMediaSrc(finalPath);
        return [<button type="button" key={`${record.taskId}:${item.resultIndex}`} className="create-collection__project"
          onClick={() => onReference({ kind: "local_file", mediaType, name, path: finalPath })}>
          <span>{mediaType === "image" ? <img src={src} alt="" loading="lazy" /> : <video src={src} preload="metadata" muted />}</span>
          <strong>{name}</strong>
        </button>];
      }))}
    </div>
  </section>;
}

export function CreateAssetsPage({ tab, onTabChange, cloudLibrary, subjects, onEditSubject, onNewCanvas, onOpenStudio, onReference, onOpenTaskHistory }: {
  readonly tab: CreateAssetTab;
  readonly onTabChange: (tab: CreateAssetTab) => void;
  readonly cloudLibrary: ReactNode;
  readonly subjects: readonly SeedreamSubject[];
  readonly onEditSubject: (subject: SeedreamSubject | null) => void;
  readonly onNewCanvas: () => void;
  readonly onOpenStudio: (studio: "shortDrama" | "motion" | "marketing", id?: string) => void;
  readonly onReference: (reference: CreateReference) => void;
  readonly onOpenTaskHistory: (taskId?: string) => void;
}) {
  return <div className="create-assets-page">
    <div className="create-assets-page__tabs" role="tablist" aria-label="资产和主体">
      {assetTabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={tab === id}
        onClick={() => onTabChange(id)}>{label}</button>)}
    </div>
    <div className="create-assets-page__content" role="tabpanel" aria-label={assetTabs.find(([id]) => id === tab)?.[1]}>
      {tab === "cloud" ? cloudLibrary
        : tab === "history" ? <CreateGenerationHistory onReference={onReference} onOpenTaskHistory={onOpenTaskHistory} />
        : tab === "boards" ? <CreateCanvasLibrary onNewCanvas={onNewCanvas} />
        : tab === "subjects" ? <CreateSubjectCollection subjects={subjects} onEdit={onEditSubject} />
        : tab === "marketing" ? <MarketingCollection onOpen={() => onOpenStudio("marketing")} onReference={onReference} />
        : <StudioCollection studio={tab} onOpen={id => onOpenStudio(tab, id)} />}
    </div>
  </div>;
}
