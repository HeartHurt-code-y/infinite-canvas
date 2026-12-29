import { ImageLightbox } from "../../components/ImageLightbox";
import "./HistoryImageResults.css";
import { Icon } from "../../components/Icon";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import {
  backendErrorMessage,
  canvasDocumentClient,
  formatBytes,
  formatRawBackendError,
  frontendLog,
  generationClient,
  promoteSeedanceDraft,
  isDesktopRuntime,
  toMediaSrc,
  type GenerationResultRecord,
  type GenerationTaskClient,
  type GenerationTaskCursor,
  type GenerationTaskDetail,
  type GenerationTaskStatus,
  type GenerationTaskSummary,
  type PromptSegment,
  type StartGenerationCommand,
} from "../../lib/backend";
import { providerResponseErrorMessage } from "../../lib/errorFormat";
import { textResultFromSource } from "../workspace/workspaceModel";
import { resultDisplayName } from "../workspace/artifactNames";
import { subscribeArtifactNameChanges } from "../workspace/artifactNameSync";
import { VideoMiddleFrame } from "../workspace/VideoMiddleFrame";
import { useLocalVideoPoster } from "../workspace/localVideoPoster";
import { RemoteVideoHistoryPanel } from "./RemoteVideoHistoryPanel";
import { HistoryDateRangeFilter } from "./HistoryDateRangeFilter";
import type { HistoryDateRange } from "./historyDateRange";
import { RegenerateGenerationDialog } from "./RegenerateGenerationDialog";
import { IMAGE_REGION_EDIT_BINDING } from "../../lib/canvasImage";
import { isMoyuKling45DraftPromotion, isMoyuKling45Model, isMoyuKlingV4Model } from "../../lib/klingV4";
import { frozenStartCommand, isRegenerableOperation } from "./regenerateGeneration";
import {
  canPromoteSeedanceDraft,
  isSeedanceDraftTask,
  seedanceDraftFinalResolutions,
  seedanceDraftPromotionProblem,
  seedanceDraftSourceTaskId,
  type SeedanceDraftFinalResolution,
} from "../../lib/seedanceDraft";

async function revealDesktopItem(path: string): Promise<void> {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}

/** 历史记录列表的状态筛选。 */
type HistoryStatusFilter = "all" | "running" | "succeeded" | "failed";

const HISTORY_FILTERS: readonly {
  readonly id: HistoryStatusFilter;
  readonly label: string;
}[] = [
  { id: "all", label: "全部" },
  { id: "running", label: "进行中" },
  { id: "succeeded", label: "已成功" },
  { id: "failed", label: "失败" },
];

const HISTORY_PAGE_SIZE = 30;

const OPERATION_LABELS: Record<string, string> = {
  text_to_image: "文生图",
  image_to_image: "图片参考生成",
  video_generation: "视频生成",
  text_generation: "文本生成",
};

const TASK_STATUS_LABELS: Record<string, string> = {
  created: "已创建",
  submitting: "提交中",
  retry_wait: "重试等待",
  queued: "排队中",
  running: "生成中",
  succeeded: "已成功",
  failed: "失败",
  unknown: "结果未知",
  interrupted: "已中断",
  cancelled: "已取消",
};

const SAVE_STATUS_LABELS: Record<string, string> = {
  pending: "等待保存",
  writing: "正在写入",
  succeeded: "已保存到本机",
  failed: "保存失败",
  interrupted: "保存已中断",
  cancelled: "已取消",
  local_missing: "本地文件缺失",
  conflict: "文件冲突",
};

const ATTEMPT_PHASE_LABELS: Record<string, string> = {
  resolve: "素材解析",
  submit: "提交",
  observe: "状态查询",
  text_generation: "文本生成",
};

const ATTEMPT_OUTCOME_LABELS: Record<string, string> = {
  succeeded: "成功",
  failed: "失败",
  interrupted: "已中断",
  cancelled: "已取消",
};

const ERROR_KIND_LABELS: Record<string, string> = {
  validation: "输入校验",
  database: "数据库",
  credential: "访问凭据",
  transport: "网络传输",
  io: "文件读写",
  json: "数据解析",
  url: "请求地址",
  desktop: "桌面运行时",
  protocol: "供应商协议",
  not_found: "资源未找到",
  conflict: "状态冲突",
  http: "HTTP 请求",
};

/** 后端 GenerationAttemptRecord 的前端镜像（backend.ts 中以 unknown 透传）。 */
interface HistoryAttemptRecord {
  readonly id: string;
  readonly attemptNumber: number;
  readonly phase: string;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
  readonly backoffMs: number | null;
  readonly outcome: string;
  readonly error: unknown;
}

function isUnknownRecord(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 供应商常把 JSON 响应体再次塞进错误对象的字符串字段中。展示前把这类字符串
 * 恢复成结构化对象，避免界面里充满转义引号与 `\\n`。
 */
function normalizeEmbeddedJson(
  value: unknown,
  depth = 0,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (depth > 10) return value;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        return normalizeEmbeddedJson(JSON.parse(trimmed), depth + 1, seen);
      } catch {
        return value;
      }
    }
    return value;
  }
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      stack: value.stack,
    };
  }
  if (value == null || typeof value !== "object") return value;
  if (seen.has(value)) return "[循环引用]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value.map((item) => normalizeEmbeddedJson(item, depth + 1, seen));
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, normalizeEmbeddedJson(item, depth + 1, seen)]),
  );
}

function formatHistoryPayload(value: unknown, emptyText = "（无内容）"): string {
  if (value == null || value === "") return emptyText;
  const normalized = normalizeEmbeddedJson(value);
  if (typeof normalized === "string") return normalized;
  try {
    return JSON.stringify(normalized, null, 2) ?? String(normalized);
  } catch {
    // 兜底也只给一句人话：原始 payload 归「展开完整报错」与日志，不往界面上印。
    return backendErrorMessage(value);
  }
}

function findDiagnosticMessage(value: unknown, depth = 0): string | null {
  if (depth > 5 || value == null) return null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || null;
  }
  if (!isUnknownRecord(value)) return null;

  for (const key of ["message", "msg", "error_description", "reason", "source"]) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  for (const key of ["error", "details", "detail", "response", "body", "rawResponse"]) {
    const candidate = findDiagnosticMessage(value[key], depth + 1);
    if (candidate) return candidate;
  }
  return null;
}

function diagnosticKind(value: unknown): string | null {
  if (!isUnknownRecord(value)) return null;
  for (const key of ["kind", "code", "type"]) {
    const candidate = value[key];
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim();
  }
  return null;
}

function payloadFormat(value: unknown): string {
  if (value == null || value === "") return "EMPTY";
  const normalized = normalizeEmbeddedJson(value);
  return normalized != null && typeof normalized === "object" ? "JSON" : "TEXT";
}

function providerCallFailed(call: GenerationTaskDetail["calls"][number]): boolean {
  return call.runtimeError != null || (call.httpStatus != null && call.httpStatus >= 400);
}

function providerCallStatus(call: GenerationTaskDetail["calls"][number]): string {
  if (call.runtimeError != null) return "调用异常";
  if (call.httpStatus == null) return "未收到状态";
  return `HTTP ${call.httpStatus}`;
}

/** 先展示人能读懂的失败原因，完整错误记录按需展开，兼顾扫描效率与排障信息完整性。 */
function HistoryDiagnostic({
  label,
  value,
  httpStatus,
}: {
  readonly label: string;
  readonly value: unknown;
  readonly httpStatus?: number | null;
}) {
  const normalized = normalizeEmbeddedJson(value);
  const message = providerResponseErrorMessage(normalized, httpStatus) ?? (
    isUnknownRecord(normalized) && typeof normalized["message"] === "string"
      ? backendErrorMessage(normalized)
      : findDiagnosticMessage(normalized) ?? "没有可用的错误摘要，请展开查看完整技术详情。"
  );
  const kind = diagnosticKind(normalized);
  return (
    <div className="history-diagnostic" role="group" aria-label={label}>
      <div className="history-diagnostic__summary">
        <Icon name="warning-circle" aria-hidden="true" size="lg" />
        <div>
          <span className="history-diagnostic__label">
            {label}
            {kind ? ` · ${ERROR_KIND_LABELS[kind] ?? kind}` : ""}
          </span>
          <p>{message}</p>
        </div>
      </div>
      <details className="history-diagnostic__details">
        <summary>
          <Icon
            name="caret-right"
            className="history-disclosure__caret"
            aria-hidden="true"
            size="sm"
          />
          完整技术详情
        </summary>
        <pre className="history-raw" tabIndex={0}>
          {formatHistoryPayload(normalized)}
        </pre>
      </details>
    </div>
  );
}

function HistoryPayload({
  label,
  value,
  emptyText,
  open = false,
}: {
  readonly label: string;
  readonly value: unknown;
  readonly emptyText?: string;
  readonly open?: boolean;
}) {
  return (
    <details className="history-payload" open={open}>
      <summary>
        <Icon
          name="caret-right"
          className="history-disclosure__caret"
          aria-hidden="true"
          size="sm"
        />
        <span>{label}</span>
        <span className="history-payload__format">{payloadFormat(value)}</span>
      </summary>
      <pre className="history-raw" tabIndex={0}>
        {formatHistoryPayload(value, emptyText)}
      </pre>
    </details>
  );
}

function formatDateTime(timestamp: number | null): string {
  if (timestamp == null) return "--";
  return new Date(timestamp).toLocaleString([], {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatDuration(fromMs: number | null, toMs: number | null): string | null {
  if (fromMs == null || toMs == null || toMs < fromMs) return null;
  const seconds = Math.round((toMs - fromMs) / 1000);
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return `${minutes} 分 ${rest} 秒`;
  return `${Math.floor(minutes / 60)} 时 ${minutes % 60} 分 ${rest} 秒`;
}

function formatTokens(value: number | null): string {
  return value == null ? "--" : value.toLocaleString();
}

function statusFilterToStatuses(filter: HistoryStatusFilter): GenerationTaskStatus[] | null {
  if (filter === "all") return null;
  if (filter === "running") return ["created", "submitting", "retry_wait", "queued", "running"];
  if (filter === "succeeded") return ["succeeded"];
  return ["failed", "unknown", "interrupted", "cancelled"];
}

/** 从任务的逻辑请求（StartGenerationCommand）中提取提示词段。 */
function promptSegmentsFromDetail(detail: GenerationTaskDetail): PromptSegment[] {
  const request = detail.logicalRequest as { prompt?: unknown; userPrompt?: unknown } | null;
  if (detail.summary.operation === "text_generation" && typeof request?.userPrompt === "string") {
    return [{ kind: "text", text: request.userPrompt }];
  }
  if (request == null || !Array.isArray(request.prompt)) return [];
  return request.prompt as PromptSegment[];
}

/**
 * 渲染提示词段：文本原样，@引用显示为只读 chip。
 * chip 复用画布提示词的 `.mention-chip`，让全站 @ 引用共用同一支绿色（见 tokens.css）。
 */
function HistoryPromptSegments({ segments }: { readonly segments: readonly PromptSegment[] }) {
  if (segments.length === 0) {
    return <p className="history-empty-note">该任务没有记录提示词。</p>;
  }
  return (
    <p className="history-prompt-text">
      {segments.map((segment, index) =>
        segment.kind === "text" ? (
          <span key={index}>{segment.text}</span>
        ) : (
          <span key={index} className="mention-chip" title={segment.displayNameSnapshot}>
            @{segment.displayNameSnapshot}
          </span>
        ),
      )}
    </p>
  );
}

/** 全屏媒体浏览：图片完整展示、视频带播放控件，可在任务的多个结果间切换。 */
function HistoryLightbox({
  results,
  index,
  onIndexChange,
  onClose,
}: {
  readonly results: readonly GenerationResultRecord[];
  readonly index: number;
  readonly onIndexChange: (index: number) => void;
  readonly onClose: () => void;
}) {
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const result = results[index];

  // 模态焦点陷阱：焦点锁在预览里（Tab 不会跑到背后的历史面板上），Esc 关闭，
  // 关闭后焦点回到打开预览的那个元素。
  const trap = useModalFocusTrap({
    active: result?.mediaType !== "image",
    onEscape: onClose,
    initialFocusRef: closeButtonRef,
  });

  if (result == null) return null;
  if (result.mediaType === "image") {
    const images = results.filter(entry => entry.mediaType === "image" && entry.finalPath);
    return <ImageLightbox items={images.map(entry => ({ id: entry.taskId + "#" + entry.resultIndex,
      src: toMediaSrc(entry.finalPath!), name: resultDisplayName(entry) ?? "生成图片" }))}
      index={images.indexOf(result)} onIndexChange={next => {
        const entry = images[next];
        if (entry) onIndexChange(results.indexOf(entry));
      }} onClose={onClose} />;
  }
  const hasPrev = index > 0;
  const hasNext = index < results.length - 1;
  return (
    <div
      className="history-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="媒体预览"
      ref={trap.ref}
      {...trap.containerProps}
    >
      <button
        ref={closeButtonRef}
        type="button"
        className="history-lightbox__close"
        aria-label="关闭媒体预览"
        onClick={onClose}
      >
        <Icon name="x" aria-hidden="true" size="xl" />
      </button>
      <div
        className="history-lightbox__stage"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      >
        {hasPrev ? (
          <button
            type="button"
            className="history-lightbox__nav history-lightbox__nav--prev"
            aria-label="上一个结果"
            onClick={() => onIndexChange(index - 1)}
          >
            <Icon name="caret-left" aria-hidden="true" size="xl" />
          </button>
        ) : null}
        {result.mediaType === "text" ? (
          <pre
            key={result.finalPath ?? result.resultIndex}
            className="history-lightbox__text"
            tabIndex={0}
            aria-label={`任务结果 ${index + 1} 的扩写文本`}
          >
            {textResultFromSource(result.source) ?? "（扩写文本未内联）"}
          </pre>
        ) : result.mediaType === "video" ? (
          <video
            key={result.finalPath ?? result.resultIndex}
            className="history-lightbox__media"
            src={result.finalPath ? toMediaSrc(result.finalPath) : undefined}
            controls
            autoPlay
            muted
            playsInline
          />
        ) : (
          <button
            key={result.finalPath ?? result.resultIndex}
            type="button"
            className="history-lightbox__dismiss-media"
            aria-label={`任务结果 ${index + 1}，关闭媒体预览`}
            onClick={onClose}
          >
            <img
              className="history-lightbox__media"
              src={result.finalPath ? toMediaSrc(result.finalPath) : undefined}
              alt=""
              draggable={false}
            />
          </button>
        )}
        {hasNext ? (
          <button
            type="button"
            className="history-lightbox__nav history-lightbox__nav--next"
            aria-label="下一个结果"
            onClick={() => onIndexChange(index + 1)}
          >
            <Icon name="caret-right" aria-hidden="true" size="xl" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

type HistoryTab = "generation" | "remoteVideo";

/** 历史记录生成结果缩略图：宽度 100%，高度按媒体原始比例自适应，object-fit: contain 保证不裁剪。 */
function HistoryResultVisual({
  src,
  finalPath,
  mediaType,
  alt,
}: {
  readonly src: string;
  readonly finalPath: string;
  readonly mediaType: "image" | "video";
  readonly alt: string;
}) {
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const poster = useLocalVideoPoster(mediaType === "video" ? finalPath : null);
  const [failedPosterSrc, setFailedPosterSrc] = useState<string | null>(null);
  const posterSrc = poster.src !== failedPosterSrc ? poster.src : null;
  const nativePosterPending =
    mediaType === "video" &&
    isDesktopRuntime() &&
    posterSrc == null &&
    !poster.unavailable &&
    poster.src == null;
  const containerStyle: CSSProperties =
    aspectRatio != null ? { aspectRatio: `${aspectRatio}` } : {};
  const placeholder = (
    <Icon
      name={mediaType === "video" ? "video-camera" : "image-square"}
      aria-hidden="true"
      size="xl"
    />
  );

  return (
    <span
      className={`history-result__visual${aspectRatio != null ? " history-result__visual--auto" : ""}`}
      style={containerStyle}
    >
      {failed ? (
        <span className="history-result__missing">{placeholder}</span>
      ) : mediaType === "video" && posterSrc != null ? (
        <img
          src={posterSrc}
          alt={alt}
          draggable={false}
          onLoad={() => {
            if (poster.width != null && poster.height != null) {
              setAspectRatio(poster.width / poster.height);
            }
          }}
          onError={() => setFailedPosterSrc(posterSrc)}
        />
      ) : nativePosterPending ? (
        placeholder
      ) : mediaType === "video" ? (
        // 弹层不在画布视口里：必须 eager，否则封面会按画布几何被判不可见，src 永不挂上。
        // 中间帧定位前先露出类型图标，避免 WebView seek 挂起时只剩一块灰底。
        <VideoMiddleFrame
          src={src}
          eager
          firstFrame
          placeholder={placeholder}
          onAspectRatioChange={setAspectRatio}
          onLoadError={() => setFailed(true)}
        />
      ) : (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          draggable={false}
          onError={() => setFailed(true)}
          onLoad={(event) => {
            const img = event.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              setAspectRatio(img.naturalWidth / img.naturalHeight);
            }
          }}
        />
      )}
    </span>
  );
}

const HISTORY_TABS: readonly { readonly id: HistoryTab; readonly label: string }[] = [
  { id: "generation", label: "生成任务" },
  { id: "remoteVideo", label: "远程视频" },
];

/** 历史记录范围：当前画布（默认）或全部画布。远程视频历史与画布无关，不参与切换。 */
type HistoryScope = "canvas" | "all";

const HISTORY_SCOPES: readonly { readonly id: HistoryScope; readonly label: string }[] = [
  { id: "canvas", label: "当前画布" },
  { id: "all", label: "全部画布" },
];

/**
 * 生成任务列表的画布过滤：全部画布时显式传 null（后端 `(?1 IS NULL OR canvas_id = ?1)`
 * 即不过滤），当前画布时沿用原有「有 canvasId 才带」的语义。
 */
function generationScopeQuery(
  scope: HistoryScope,
  canvasId: string | undefined,
): { readonly canvasId: string | null } | { readonly canvasId?: string } {
  if (scope === "all") return { canvasId: null };
  return canvasId ? { canvasId } : {};
}

export function HistoryDialog({
  open,
  onClose,
  client = generationClient,
  canvasId,
  initialTab = "generation",
  initialTaskId,
  onRegenerateGeneration,
  onRestoreImage,
  onPromoteSeedanceDraft,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly client?: GenerationTaskClient;
  readonly canvasId?: string;
  readonly initialTab?: HistoryTab;
  readonly initialTaskId?: string | null;
  /** 从历史重新生成时由宿主创建全新任务（并负责画布占位卡片）；缺省时直接调用 client.start。 */
  readonly onRegenerateGeneration?: (command: StartGenerationCommand) => Promise<string>;
  readonly onRestoreImage?: (detail: GenerationTaskDetail, result: GenerationResultRecord) => Promise<void>;
  readonly onPromoteSeedanceDraft?: (draft: GenerationTaskDetail, resolution: SeedanceDraftFinalResolution) => Promise<string>;
}) {
  const [activeTab, setActiveTab] = useState<HistoryTab>(initialTab ?? "generation");
  const [remoteVideoVisited, setRemoteVideoVisited] = useState(initialTab === "remoteVideo");
  const linkedTaskIdRef = useRef<string | null>(initialTaskId ?? null);
  const [searchDraft, setSearchDraft] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<HistoryStatusFilter>("all");
  const [scope, setScope] = useState<HistoryScope>("canvas");
  // 跨画布浏览时的归属标注：画布 id → 标题，切到「全部画布」时取一次本地画布清单。
  const [canvasTitles, setCanvasTitles] = useState<ReadonlyMap<string, string>>(new Map());
  const [dateRange, setDateRange] = useState<HistoryDateRange>({});
  const [tasks, setTasks] = useState<readonly GenerationTaskSummary[]>([]);
  const [cursor, setCursor] = useState<GenerationTaskCursor | null>(null);
  // 首页是否已请求完成（含失败）：区分「加载中」与「确实没有任务」。
  const [listLoaded, setListLoaded] = useState(false);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<unknown>(null);
  // 重新生成成功后递增，强制列表回到第一页并选中新任务。
  const [listRevision, setListRevision] = useState(0);
  const [detailRevision, setDetailRevision] = useState(0);
  useEffect(() => {
    if (!open) return;
    return subscribeArtifactNameChanges(() => {
      setListRevision((value) => value + 1);
      setDetailRevision((value) => value + 1);
    });
  }, [open]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(initialTaskId ?? null);
  const [detail, setDetail] = useState<GenerationTaskDetail | null>(null);
  const [detailError, setDetailError] = useState<unknown>(null);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [regenerateEditorTask, setRegenerateEditorTask] = useState<GenerationTaskDetail | null>(
    null,
  );
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreError, setRestoreError] = useState<unknown>(null);
  const restoreBusyRef = useRef(false);
  useEffect(() => setRestoreError(null), [selectedTaskId]);
  const [regenerateBusy, setRegenerateBusy] = useState(false);
  const [regenerateError, setRegenerateError] = useState<unknown>(null);
  const [regenerateMessage, setRegenerateMessage] = useState<string | null>(null);
  const [draftPromotionBusy, setDraftPromotionBusy] = useState(false);
  const [draftPromotionError, setDraftPromotionError] = useState<unknown>(null);
  const draftPromotionBusyRef = useRef(false);
  const listRequestRef = useRef(0);
  const detailRequestRef = useRef(0);
  const regenerateBusyRef = useRef(false);

  // 打开对话框时加载第一页；筛选切换时重新加载（旧列表保留到新页返回，避免闪烁）。
  useEffect(() => {
    if (!open || activeTab !== "generation") return;
    const requestId = ++listRequestRef.current;
    let cancelled = false;
    void client
      .list({
        ...dateRange,
        ...generationScopeQuery(scope, canvasId),
        statuses: statusFilterToStatuses(statusFilter),
        limit: HISTORY_PAGE_SIZE,
        ...(search ? { search } : {}),
      })
      .then((page) => {
        if (cancelled || requestId !== listRequestRef.current) return;
        setTasks(page.items);
        setCursor(page.nextCursor);
        setListError(null);
        setListLoaded(true);
        // 默认选中第一项，打开即可看详情。
        const first = page.items[0];
        setSelectedTaskId(linkedTaskIdRef.current ?? first?.id ?? null);
      })
      .catch((error: unknown) => {
        if (cancelled || requestId !== listRequestRef.current) return;
        setTasks([]);
        setCursor(null);
        if (!linkedTaskIdRef.current) setSelectedTaskId(null);
        // 完整原文只进日志；ErrorAlert 收到原始错误对象，由它提摘要。
        frontendLog("error", `[history] 加载生成任务历史失败: ${formatRawBackendError(error)}`);
        setListError(error);
        setListLoaded(true);
      });
    return () => {
      cancelled = true;
      // 本实例的作废已由 cancelled 覆盖；listRequestRef 由 resetList 与下次请求递增，
      // 避免在 effect 清理阶段读写 ref（react-hooks/exhaustive-deps）。
    };
  }, [open, activeTab, statusFilter, scope, dateRange, canvasId, client, listRevision, search]);

  const resetList = () => {
    ++listRequestRef.current;
    linkedTaskIdRef.current = null;
    setTasks([]);
    setCursor(null);
    setListLoaded(false);
    setListLoading(false);
    setListError(null);
    setSelectedTaskId(null);
    setDetail(null);
    setDetailError(null);
    setLightboxIndex(null);
  };

  // 跨画布浏览需要画布名做归属标注：切到「全部画布」时取一次本地画布清单（不访问网络）。
  useEffect(() => {
    if (!open || scope !== "all") return;
    let cancelled = false;
    void canvasDocumentClient
      .list()
      .then((summaries) => {
        if (cancelled) return;
        setCanvasTitles(new Map(summaries.map((summary) => [summary.id, summary.title])));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, scope]);

  /**
   * 全部画布范围内的记录归属标注；当前画布范围返回 null（不显示）。
   * 画布清单里没有的（已删除）退回短 id，避免多条记录都读作「未知画布」而无法区分。
   */
  const canvasLabel = useCallback(
    (id: string): string | null => {
      if (scope !== "all") return null;
      const title = canvasTitles.get(id);
      if (title != null && title !== "") return title;
      if (canvasId != null && id === canvasId) return "当前画布";
      return `画布 ${id.slice(0, 8)}`;
    },
    [scope, canvasTitles, canvasId],
  );

  // 关闭时清空详情与浏览状态，避免下次打开闪现上一次的内容。
  // 清理放在关闭事件（而非 effect）中执行：setState 必须由事件驱动。
  const handleClose = useCallback(() => {
    setDetail(null);
    setDetailError(null);
    setLightboxIndex(null);
    onClose();
  }, [onClose]);
  const handleLightboxClose = useCallback(() => {
    setLightboxIndex(null);
  }, []);

  const loadMore = useCallback(async () => {
    if (cursor == null || listLoading || !listLoaded) return;
    const requestId = ++listRequestRef.current;
    setListLoading(true);
    setListError(null);
    try {
      const page = await client.list({
        ...dateRange,
        ...generationScopeQuery(scope, canvasId),
        statuses: statusFilterToStatuses(statusFilter),
        cursor,
        ...(search ? { search } : {}),
        limit: HISTORY_PAGE_SIZE,
      });
      if (requestId !== listRequestRef.current) return;
      setTasks((current) => [...current, ...page.items]);
      setCursor(page.nextCursor);
    } catch (error: unknown) {
      if (requestId !== listRequestRef.current) return;
      // 完整原文只进日志；ErrorAlert 收到原始错误对象，由它提摘要。
      frontendLog("error", `[history] 加载更多生成任务失败: ${formatRawBackendError(error)}`);
      setListError(error);
    } finally {
      if (requestId === listRequestRef.current) setListLoading(false);
    }
  }, [client, cursor, listLoading, listLoaded, statusFilter, scope, dateRange, canvasId, search]);

  // 选中任务后加载完整详情（含尝试、供应商调用、结果与最终错误）。
  // 请求期间保留旧详情（标准主从布局），响应到达后整体替换。
  useEffect(() => {
    if (!open || activeTab !== "generation" || selectedTaskId == null) return;
    const requestId = ++detailRequestRef.current;
    let cancelled = false;
    void client
      .get(selectedTaskId)
      .then((record) => {
        if (cancelled || requestId !== detailRequestRef.current) return;
        setDetail(record);
        setDetailError(null);
      })
      .catch((error: unknown) => {
        if (cancelled || requestId !== detailRequestRef.current) return;
        setDetail(null);
        // 完整原文只进日志；ErrorAlert 收到原始错误对象，由它提摘要。
        frontendLog("error", `[history] 加载任务详情失败: ${formatRawBackendError(error)}`);
        setDetailError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeTab, client, selectedTaskId, detailRevision]);

  const selectHistoryTab = (tab: HistoryTab) => {
    setActiveTab(tab);
    setLightboxIndex(null);
    if (tab === "remoteVideo") setRemoteVideoVisited(true);
  };

  const selectLinkedGenerationTask = (taskId: string) => {
    linkedTaskIdRef.current = taskId;
    setDetail(null);
    setDetailError(null);
    setSelectedTaskId(taskId);
    selectHistoryTab("generation");
  };

  // Esc：lightbox 打开时优先关闭 lightbox，其次关闭整个对话框。
  // 焦点陷阱接管键盘之后，Esc 走这里（不再是容器上的 onKeyDown）。
  const handleEscape = useCallback(() => {
    if (lightboxIndex != null) {
      setLightboxIndex(null);
      return;
    }
    handleClose();
  }, [lightboxIndex, handleClose]);

  // 模态焦点陷阱：焦点锁在对话框内（Tab 不会跑到背后的画布上），关闭后焦点回到
  // 打开历史记录的那个元素。
  const trap = useModalFocusTrap({ active: open, onEscape: handleEscape });

  /** 原任务直接重新生成：按冻结请求创建全新任务，刷新列表并选中新任务。 */
  const submitRegenerate = useCallback(
    async (command: StartGenerationCommand) => {
      if (regenerateBusyRef.current) return;
      regenerateBusyRef.current = true;
      setRegenerateBusy(true);
      setRegenerateError(null);
      setRegenerateMessage(null);
      try {
        const starter =
          onRegenerateGeneration ?? ((next: StartGenerationCommand) => client.start(next));
        const newTaskId = await starter(command);
        setRegenerateMessage(`已创建新的生成任务 ${newTaskId}。`);
        setRegenerateEditorTask(null);
        linkedTaskIdRef.current = newTaskId;
        setListRevision((value) => value + 1);
      } catch (error: unknown) {
        // 完整原文只进日志；ErrorAlert 收到原始错误对象，由它提摘要。
        frontendLog("error", `[history] 重新生成失败: ${formatRawBackendError(error)}`);
        setRegenerateError(error);
      } finally {
        regenerateBusyRef.current = false;
        setRegenerateBusy(false);
      }
    },
    [client, onRegenerateGeneration],
  );

  const openRegenerateEditor = (task: GenerationTaskDetail) => {
    setRegenerateError(null);
    setRegenerateMessage(null);
    setRegenerateEditorTask(task);
  };

  const [cancelBusy, setCancelBusy] = useState(false);
  const [cancelError, setCancelError] = useState<unknown>(null);
  const [cancelMessage, setCancelMessage] = useState<string | null>(null);
  const [cancelResultTaskId, setCancelResultTaskId] = useState<string | null>(null);
  const [queryBusy, setQueryBusy] = useState(false);
  const [queryError, setQueryError] = useState<unknown>(null);
  const resumeKlingQuery = async () => {
    if (queryBusy || detail == null) return;
    setQueryBusy(true);
    setQueryError(null);
    try {
      await client.queryVideoTaskNow(detail.summary.id);
      setListRevision(value => value + 1);
      setDetailRevision(value => value + 1);
    } catch (error: unknown) {
      setQueryError(error);
    } finally { setQueryBusy(false); }
  };
  const submitCancel = useCallback(async () => {
    if (cancelBusy || !detail?.summary.canCancelUpstream) return;
    setCancelResultTaskId(detail.summary.id);
    setCancelBusy(true);
    setCancelError(null);
    setCancelMessage(null);
    try {
      await client.cancel(detail.summary.id);
      setCancelMessage("供应商已确认取消任务。");
      setListRevision((value) => value + 1);
      setDetailRevision((value) => value + 1);
    } catch (error: unknown) {
      // 完整原文只进日志；ErrorAlert 收到原始错误对象，由它提摘要。
      frontendLog("error", `[history] 取消任务失败: ${formatRawBackendError(error)}`);
      setCancelError(error);
    } finally {
      setCancelBusy(false);
    }
  }, [cancelBusy, client, detail]);

  const submitDraftPromotion = async (draft: GenerationTaskDetail, resolution: SeedanceDraftFinalResolution) => {
    if (draftPromotionBusyRef.current || !canPromoteSeedanceDraft(draft)) return;
    draftPromotionBusyRef.current = true;
    setDraftPromotionBusy(true);
    setDraftPromotionError(null);
    try {
      const taskId = onPromoteSeedanceDraft
        ? await onPromoteSeedanceDraft(draft, resolution)
        : await promoteSeedanceDraft(draft.summary.id, resolution);
      linkedTaskIdRef.current = taskId;
      setDetail(null);
      setSelectedTaskId(taskId);
      setListRevision((value) => value + 1);
    } catch (error: unknown) {
      setDraftPromotionError(error);
    } finally {
      draftPromotionBusyRef.current = false;
      setDraftPromotionBusy(false);
    }
  };

  const summary = detail?.summary ?? null;
  const sourceDraftTaskId = detail ? seedanceDraftSourceTaskId(detail) : null;
  const isDraft = detail ? isSeedanceDraftTask(detail) : false;
  const kling45Draft = (() => {
    if (!detail || !isMoyuKling45Model(detail.summary.remoteModelIdSnapshot ?? "")) return null;
    for (let index = detail.calls.length - 1; index >= 0; index -= 1) {
      const raw = detail.calls[index]?.rawResponse;
      if (!raw) continue;
      try {
        const envelope = JSON.parse(raw) as { data?: { usage?: { resolution?: unknown }; data?: { data?: Array<{ outputs?: Array<{ id?: unknown; expires_at?: unknown }> }> } } };
        const output = envelope.data?.data?.data?.[0]?.outputs?.[0];
        if (typeof output?.id === "string" && output.id && (envelope.data?.usage?.resolution === "480p" || typeof output.expires_at === "number")) {
          return { id: output.id, expiresAt: typeof output.expires_at === "number" ? output.expires_at : null };
        }
      } catch { /* ignore non-JSON or partial call body */ }
    }
    return null;
  })();
  const draftPromotionProblem = detail ? seedanceDraftPromotionProblem(detail) : null;
  const frozenCommand = useMemo(() => (detail ? frozenStartCommand(detail) : null), [detail]);
  const isImageRegionEdit = frozenCommand?.modelDefinitionId.endsWith("::" + IMAGE_REGION_EDIT_BINDING) === true ||
    frozenCommand?.explicitMedia?.some(input => input.role === "mask") === true;
  const isKling45DraftPromotion = isMoyuKling45DraftPromotion(
    detail?.summary.remoteModelIdSnapshot,
    frozenCommand?.parameters,
  );
  /*
   * 长视频的片段任务不能从这里「重新生成」。
   *
   * 片段的 source_node_id 是 `long-video:<任务>:<镜头>`，画布上没有对应节点：
   * 重新生成会创建一个全新任务，却不会挂到任何节点上（没有占位卡片），
   * 编排器也不会认领它（不在镜头的 attempts 里）——用户付了钱，成片却不会包含它。
   * 要重做某一段，去长视频的创作过程里点「重试失败片段」。
   */
  const isLongVideoSegment = detail?.summary.sourceNodeId?.startsWith("long-video:") === true;
  const canRegenerate =
    detail != null &&
    sourceDraftTaskId == null &&
    !isLongVideoSegment &&
    detail.summary.sourceNodeId !== "remote-video-history" &&
    isRegenerableOperation(summary?.operation ?? "");
  const promptSegments = useMemo(() => (detail ? promptSegmentsFromDetail(detail) : []), [detail]);
  const resultErrorsExist = detail?.results.some((result) => result.error != null) === true;
  const attempts = useMemo(
    () => (detail ? (detail.attempts as readonly HistoryAttemptRecord[]) : []),
    [detail],
  );
  const viewableResults = useMemo(
    () =>
      detail
        ? detail.results.filter(
            (result) => result.finalPath != null && result.saveStatus === "succeeded",
          )
        : [],
    [detail],
  );

  if (!open) return null;

  /*
   * 模态一律 **portal 到 body**。
   *
   * 焦点陷阱的「冻结背景」是按 `document.body` 的**直接子节点**做的：不在弹窗
   * 自己那条分支上的顶层子树全部置 inert。模态若留在 #root 内部，#root 就在
   * 「弹窗的祖先链」上 → 整棵 #root（含画布）被豁免 → **背景根本没被冻结**，
   * 读屏与键盘仍能落到被遮住的画布上。
   *
   * portal 到 body 之后，弹窗自己就是 body 的直接子节点，背景（#root）被正常
   * 冻结，语义才真正成立。`#root` 没有 transform/filter/contain，不构成
   * containing block，所以 `position: fixed` 的定位不受影响。
   */
  return createPortal(
    <div className="history-layer">
      <button
        type="button"
        className="history-backdrop"
        aria-label="关闭历史记录"
        onClick={handleClose}
      />
      <section
        ref={trap.ref}
        id="generation-history-dialog"
        className="history-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="generation-history-title"
        {...trap.containerProps}
      >
        <header className="history-dialog__header">
          <span className="history-dialog__eyebrow">
            <Icon name="clock" aria-hidden="true" size="sm" />
            历史记录
          </span>
          <h2 id="generation-history-title">
            {activeTab === "remoteVideo" ? "远程任务历史" : "生成任务历史"}
          </h2>
          <p>
            {activeTab === "remoteVideo"
              ? "查询视频任务历史，并为应用异常关闭导致的任务续约远程查询。"
              : "所有媒体与文本生成任务的调用、token 用量、完整产物与报错。"}
          </p>
          <div className="history-tabs" role="tablist" aria-label="历史记录类型">
            {HISTORY_TABS.map((tab) => (
              <button
                type="button"
                role="tab"
                key={tab.id}
                id={`${tab.id}-history-tab`}
                aria-controls={`${tab.id}-history-panel`}
                aria-selected={activeTab === tab.id}
                tabIndex={activeTab === tab.id ? 0 : -1}
                className={`history-tab${activeTab === tab.id ? " is-active" : ""}`}
                onClick={() => selectHistoryTab(tab.id)}
                onKeyDown={(event) => {
                  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const index = HISTORY_TABS.findIndex((entry) => entry.id === tab.id);
                  const nextIndex =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? HISTORY_TABS.length - 1
                        : event.key === "ArrowLeft"
                          ? (index - 1 + HISTORY_TABS.length) % HISTORY_TABS.length
                          : (index + 1) % HISTORY_TABS.length;
                  const next = HISTORY_TABS[nextIndex]?.id ?? "generation";
                  selectHistoryTab(next);
                  document.getElementById(`${next}-history-tab`)?.focus();
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
          {activeTab === "remoteVideo" ? null : (
            <div className="history-scope" role="radiogroup" aria-label="历史记录范围">
              {HISTORY_SCOPES.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={scope === option.id}
                  className={`history-scope__option${scope === option.id ? " is-active" : ""}`}
                  onClick={() => {
                    if (scope === option.id) return;
                    resetList();
                    setScope(option.id);
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            className="history-dialog__close"
            aria-label="关闭历史记录"
            onClick={handleClose}
          >
            <Icon name="x" aria-hidden="true" size="lg" />
          </button>
        </header>

        {remoteVideoVisited && open ? (
          <div
            className={activeTab === "remoteVideo" ? "history-dialog__body history-dialog__body--single" : undefined}
            id="remoteVideo-history-panel"
            role="tabpanel"
            aria-labelledby="remoteVideo-history-tab"
            hidden={activeTab !== "remoteVideo"}
          >
            <RemoteVideoHistoryPanel onSelectGenerationTask={selectLinkedGenerationTask} />
          </div>
        ) : null}
        <div
          className={activeTab === "generation" ? "history-dialog__body" : undefined}
          hidden={activeTab !== "generation"}
          role="tabpanel"
          id="generation-history-panel"
          aria-labelledby="generation-history-tab"
        >
          <aside className="history-list" aria-label="任务列表">
            <div className="history-list__toolbar">
              <form
                className="history-name-search"
                onSubmit={(event) => {
                  event.preventDefault();
                  resetList();
                  setSearch(searchDraft.trim());
                  setListRevision((current) => current + 1);
                }}
              >
                <input
                  aria-label="搜索任务名称、文件名或任务 ID"
                  aria-describedby={listError ? "generation-history-list-error" : undefined}
                  placeholder="任务名称 / 文件名 / 任务 ID"
                  value={searchDraft}
                  onChange={(event) => setSearchDraft(event.target.value)}
                />
                <button type="submit">搜索</button>
              </form>
              <div className="history-filters" role="tablist" aria-label="状态筛选">
                {HISTORY_FILTERS.map((filter) => (
                  <button
                    key={filter.id}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === filter.id}
                    aria-describedby={listError ? "generation-history-list-error" : undefined}
                    className={`history-filter${statusFilter === filter.id ? " is-active" : ""}`}
                    onClick={() => {
                      if (filter.id === statusFilter) return;
                      resetList();
                      setStatusFilter(filter.id);
                    }}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>
              <HistoryDateRangeFilter
                onApply={(range) => {
                  resetList();
                  setDateRange(range);
                }}
              />
            </div>
            <div className="history-list__scroll">
              {listError ? (
                <div className="history-list__error">
                  <ErrorAlert
                    id="generation-history-list-error"
                    error={listError}
                    hint={
                      isDesktopRuntime()
                        ? "重新读取任务列表即可重试，不会重新提交生成。"
                        : "请在桌面应用中查看本机任务历史。"
                    }
                  />
                  <button
                    type="button"
                    aria-describedby="generation-history-list-error"
                    onClick={() => {
                      setListError(null);
                      setListLoaded(false);
                      setListRevision((value) => value + 1);
                    }}
                  >
                    重新读取任务列表
                  </button>
                </div>
              ) : null}
              {!listError && !listLoaded ? (
                <p className="history-list__empty">正在加载任务记录…</p>
              ) : null}
              {!listError && listLoaded && tasks.length === 0 ? (
                <p className="history-list__empty">没有符合条件的任务。</p>
              ) : null}
              <ul className="history-items">
                {tasks.map((task) => {
                  const operationTitle = OPERATION_LABELS[task.operation] ?? task.operation;
                  const modelTitle = task.remoteModelIdSnapshot ?? task.modelDefinitionId;
                  const listItemTitle = `${operationTitle} · ${modelTitle}（${TASK_STATUS_LABELS[task.status] ?? task.status}）`;
                  const canvasName = canvasLabel(task.canvasId);
                  return (
                    <li key={task.id}>
                      <button
                        type="button"
                        className={`history-item${selectedTaskId === task.id ? " is-selected" : ""}`}
                        title={listItemTitle}
                        onClick={() => {
                          linkedTaskIdRef.current = null;
                          setSelectedTaskId(task.id);
                        }}
                        aria-current={selectedTaskId === task.id ? "true" : undefined}
                        aria-describedby={
                          selectedTaskId === task.id && detailError
                            ? "generation-history-detail-error"
                            : undefined
                        }
                      >
                        <span className="history-item__top">
                          <span
                            className={`history-item__status history-item__status--${task.status}`}
                          >
                            {task.status === "succeeded" ? (
                              <Icon name="check-circle" aria-hidden="true" size="sm" />
                            ) : task.status === "failed" ||
                              task.status === "unknown" ||
                              task.status === "interrupted" ||
                              task.status === "cancelled" ? (
                              <Icon name="warning-circle" aria-hidden="true" size="sm" />
                            ) : (
                              <Icon name="circle-notch" aria-hidden="true" size="sm" />
                            )}
                            {TASK_STATUS_LABELS[task.status] ?? task.status}
                          </span>
                          {task.tokens?.totalTokens != null ? (
                            <span className="history-item__tokens">
                              {task.tokens.totalTokens.toLocaleString()} tokens
                            </span>
                          ) : null}
                        </span>
                        <span className="history-item__title">
                          {task.outputName ?? `${operationTitle} · ${modelTitle}`}
                        </span>
                        <span className="history-item__meta">
                          {canvasName != null ? (
                            <span className="history-item__canvas" title={`画布：${canvasName}`}>
                              {canvasName}
                            </span>
                          ) : null}
                          {formatDateTime(task.createdAt)}
                          {task.completedAt != null && task.completedAt > task.createdAt
                            ? ` · 耗时 ${formatDuration(task.createdAt, task.completedAt) ?? "--"}`
                            : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {cursor != null ? (
                <button
                  type="button"
                  className="history-list__more"
                  disabled={listLoading}
                  aria-describedby={listError ? "generation-history-list-error" : undefined}
                  onClick={() => {
                    void loadMore();
                  }}
                >
                  {listLoading ? "加载中…" : "加载更多"}
                </button>
              ) : null}
            </div>
          </aside>

          <div className="history-detail" aria-label="任务详情">
            {selectedTaskId == null ? (
              <p className="history-detail__placeholder">
                <Icon name="magnifying-glass" aria-hidden="true" size="xl" />
                在左侧选择一个任务查看详情。
              </p>
            ) : detailError != null && detail == null ? (
              <div className="history-detail__error">
                <ErrorAlert
                  id="generation-history-detail-error"
                  error={detailError}
                  hint="重新读取原任务详情；若任务已被删除，请从列表选择其他记录。"
                />
                <button
                  type="button"
                  aria-describedby="generation-history-detail-error"
                  onClick={() => {
                    setDetailError(null);
                    setDetailRevision((value) => value + 1);
                  }}
                >
                  重新读取任务详情
                </button>
              </div>
            ) : detail == null || summary == null ? (
              <p className="history-detail__placeholder">正在读取任务详情…</p>
            ) : (
              <div className="history-detail__scroll">
                <section className="history-section">
                  <h3>任务概要</h3>
                  <dl className="history-facts">
                    {summary.outputName ? (
                      <div>
                        <dt>生成时名称</dt>
                        <dd>{summary.outputName}</dd>
                      </div>
                    ) : null}
                    <div>
                      <dt>任务 ID</dt>
                      <dd className="history-mono">{summary.id}</dd>
                    </div>
                    {scope === "all" ? (
                      <div>
                        <dt>画布</dt>
                        <dd>
                          {canvasLabel(summary.canvasId) ?? summary.canvasId}
                          {summary.canvasId === canvasId ? null : "（重新生成会写回该画布）"}
                        </dd>
                      </div>
                    ) : null}
                    <div>
                      <dt>状态</dt>
                      <dd>{TASK_STATUS_LABELS[summary.status] ?? summary.status}</dd>
                    </div>
                    <div>
                      <dt>操作类型</dt>
                      <dd>{OPERATION_LABELS[summary.operation] ?? summary.operation}</dd>
                    </div>
                    <div>
                      <dt>供应商</dt>
                      <dd>{summary.providerDisplayNameSnapshot}</dd>
                    </div>
                    <div>
                      <dt>模型</dt>
                      <dd>{summary.remoteModelIdSnapshot ?? summary.modelDefinitionId}</dd>
                    </div>
                    <div>
                      <dt>远程任务 ID</dt>
                      <dd className="history-mono">{summary.remoteTaskId ?? "--"}</dd>
                    </div>
                    {kling45Draft ? (
                      <>
                        <div>
                          <dt>样片 ID</dt>
                          <dd className="history-mono">{kling45Draft.id}</dd>
                        </div>
                        {kling45Draft.expiresAt != null ? (
                          <div>
                            <dt>转正片截止</dt>
                            <dd>{formatDateTime(kling45Draft.expiresAt)}</dd>
                          </div>
                        ) : null}
                      </>
                    ) : null}
                    <div>
                      <dt>创建时间</dt>
                      <dd>{formatDateTime(summary.createdAt)}</dd>
                    </div>
                    <div>
                      <dt>完成时间</dt>
                      <dd>{formatDateTime(summary.completedAt)}</dd>
                    </div>
                    <div>
                      <dt>耗时</dt>
                      <dd>{formatDuration(summary.createdAt, summary.completedAt) ?? "--"}</dd>
                    </div>
                  </dl>
                </section>

                {isDraft ? (
                  <section className="history-section">
                    <h3>草稿样片转正片</h3>
                    <p className="history-regenerate__note">
                      请先预览下方样片。选择分辨率后会发起独立付费任务，正片自动复用样片的提示词和素材。
                    </p>
                    <div className="history-regenerate">
                      {seedanceDraftFinalResolutions(summary.adapterIdSnapshot).map(resolution => (
                        <button
                          key={resolution}
                          type="button"
                          className="history-regenerate__primary"
                          disabled={draftPromotionBusy || !canPromoteSeedanceDraft(detail)}
                          aria-describedby={
                            draftPromotionError != null || draftPromotionProblem ? "history-draft-promotion-error" : undefined
                          }
                          onClick={() => void submitDraftPromotion(detail, resolution)}
                        >
                          {draftPromotionBusy ? "提交正片中…" : `生成 ${resolution.toUpperCase()} 正片`}
                        </button>
                      ))}
                    </div>
                    {summary.status !== "succeeded" ? (
                      <p className="history-empty-note">样片成功后才能生成正片。</p>
                    ) : null}
                    {draftPromotionError != null || draftPromotionProblem ? (
                      <ErrorAlert
                        raw
                        id="history-draft-promotion-error"
                        error={draftPromotionError ?? draftPromotionProblem}
                      />
                    ) : null}
                  </section>
                ) : null}

                {sourceDraftTaskId ? (
                  <section className="history-section">
                    <h3>1080p 正片</h3>
                    <p className="history-regenerate__note">
                      此任务引用已审核草稿生成，构图、时长、画幅与音频设置由平台复用。
                    </p>
                    <button
                      type="button"
                      onClick={() => selectLinkedGenerationTask(sourceDraftTaskId)}
                    >
                      查看原草稿样片
                    </button>
                  </section>
                ) : null}

                {summary.canCancelUpstream || cancelResultTaskId === summary.id && (cancelMessage || cancelError) ? (
                  <section className="history-section">
                    <h3>取消任务</h3>
                    {summary.canCancelUpstream && <div className="history-regenerate">
                      <button
                        type="button"
                        className="history-regenerate__primary"
                        disabled={cancelBusy}
                        aria-describedby={cancelResultTaskId === summary.id && cancelError ? "history-cancel-error" : undefined}
                        onClick={() => void submitCancel()}
                      >
                        <Icon name="x" aria-hidden="true" size="md" />
                        取消这个任务
                      </button>
                    </div>}
                    {cancelResultTaskId === summary.id && cancelMessage ? (
                      <p role="status" className="history-regenerate__message">
                        {cancelMessage}
                      </p>
                    ) : null}
                    {cancelResultTaskId === summary.id && cancelError ? (
                      <ErrorAlert
                        id="history-cancel-error"
                        error={cancelError}
                        /*
                         * 两种失败要分开说：
                         *  - 任务**已经结束**（竞态：点取消的同时它成功了/失败了）
                         *    → 重试没有意义，重试只会再得到同一个冲突；
                         *  - 其它失败（网络、权限）→ 任务可能仍在执行，可以稍后重试。
                         * 之前一律说「可能仍在执行，请稍后重试」，对第一种是误导：
                         * 用户按提示重试，必然再撞同一个冲突，白跑一趟。
                         */
                        hint={
                          /已经结束|无法取消/.test(String(cancelError))
                            ? "这个任务在取消之前就已经结束了，无需再取消。刷新列表即可看到最终结果。"
                            : "取消请求没有生效，任务可能仍在执行。请稍后重试或先核对任务状态。"
                        }
                      />
                    ) : null}
                  </section>
                ) : null}

                {summary.status === "unknown" && summary.remoteTaskId && (isMoyuKlingV4Model(summary.remoteModelIdSnapshot ?? "") || isMoyuKling45Model(summary.remoteModelIdSnapshot ?? "")) ? (
                  <section className="history-section">
                    <h3>查询原任务</h3>
                    <p className="history-regenerate__note">网关刚受理时可能短暂返回未知状态。继续查询会复用原任务号，不会重新生成或再次提交。</p>
                    <button type="button" disabled={queryBusy} onClick={() => void resumeKlingQuery()}
                      aria-describedby={queryError ? "history-kling-query-error" : undefined}>
                      {queryBusy ? "正在恢复查询…" : "继续查询原任务"}
                    </button>
                    {queryError ? <ErrorAlert id="history-kling-query-error" error={queryError} /> : null}
                  </section>
                ) : null}
                {canRegenerate ? (
                  <section className="history-section">
                    <h3>重新生成</h3>
                    {frozenCommand == null ? (
                      <p className="history-empty-note">该任务缺少可用的请求快照，无法重新生成。</p>
                    ) : (
                      <>
                        <div className="history-regenerate">
                          <button
                            type="button"
                            className="history-regenerate__primary"
                            disabled={regenerateBusy}
                            aria-describedby={
                              regenerateError ? "history-regenerate-error" : undefined
                            }
                            title="按原任务冻结的提示词与素材创建一次全新生成"
                            onClick={() => void submitRegenerate(frozenCommand)}
                          >
                            <Icon name="arrow-clockwise" aria-hidden="true" size="md" />
                            直接重新生成
                          </button>
                          {!isImageRegionEdit && !isKling45DraftPromotion ? <button
                            type="button"
                            disabled={regenerateBusy}
                            aria-describedby={
                              regenerateError ? "history-regenerate-error" : undefined
                            }
                            title="修改原任务的提示词与素材后再重新生成"
                            onClick={() => openRegenerateEditor(detail)}
                          >
                            修改后重新生成
                          </button> : null}
                        </div>
                        <p className="history-regenerate__note">
                          按原任务冻结的提示词与素材创建全新任务，原任务记录保持不变。
                        </p>
                      </>
                    )}
                    {regenerateMessage ? (
                      <p role="status" className="history-regenerate__message">
                        {regenerateMessage}
                      </p>
                    ) : null}
                    {regenerateError ? (
                      <ErrorAlert
                        id="history-regenerate-error"
                        error={regenerateError}
                        hint="先在历史中核对原任务；提交回执不明确时请查询原任务，再决定是否重新生成。"
                      />
                    ) : null}
                  </section>
                ) : null}

                <section className="history-section">
                  <h3>Token 用量</h3>
                  {summary.tokens == null ? (
                    <p className="history-empty-note">
                      该任务的供应商响应未携带 usage 字段（或响应未成功返回）。
                    </p>
                  ) : (
                    <dl className="history-facts history-facts--tokens">
                      <div>
                        <dt>Prompt tokens</dt>
                        <dd className="history-mono">
                          {formatTokens(summary.tokens.promptTokens)}
                        </dd>
                      </div>
                      <div>
                        <dt>Completion tokens</dt>
                        <dd className="history-mono">
                          {formatTokens(summary.tokens.completionTokens)}
                        </dd>
                      </div>
                      <div>
                        <dt>Total tokens</dt>
                        <dd className="history-mono">{formatTokens(summary.tokens.totalTokens)}</dd>
                      </div>
                    </dl>
                  )}
                </section>

                <section className="history-section">
                  <h3>提示词</h3>
                  <HistoryPromptSegments segments={promptSegments} />
                </section>

                {summary.operation === "text_generation" ? (
                  <section className="history-section">
                    <h3>文本产物</h3>
                    {detail.textOutput == null ? (
                      <p className="history-empty-note">
                        该文本任务没有可展示的产物，可能在模型返回前已经失败。
                      </p>
                    ) : (
                      <div className="history-call__payloads">
                        <HistoryPayload
                          label="节点采用的提示词"
                          value={detail.textOutput.optimizedPrompt}
                          open
                        />
                        <HistoryPayload
                          label="模型原始文本"
                          value={detail.textOutput.rawModelOutput}
                          open
                        />
                      </div>
                    )}
                  </section>
                ) : null}

                {summary.operation !== "text_generation" || detail.results.length > 0 ? (
                  <section
                    className={`history-section${resultErrorsExist ? " history-section--with-inline-error" : ""}`}
                  >
                    <h3>生成结果（{detail.results.length}）</h3>
                    {restoreError ? <ErrorAlert error={restoreError} /> : null}
                    {detail.results.length === 0 ? (
                      <p className="history-empty-note">该任务没有生成结果。</p>
                    ) : (
                      <div className="history-results">
                        {detail.results.map((result, index) => {
                          const isViewable =
                            result.finalPath != null && result.saveStatus === "succeeded";
                          const restore = onRestoreImage && result.mediaType === "image" ? () => onRestoreImage(detail, result) : null;
                          return (
                            <article
                              key={`${result.resultIndex}-${result.finalPath ?? index}`}
                              className={`history-result${isViewable ? " history-result--viewable" : ""}${result.mediaType === "image" ? " history-result--image" : ""}`}
                            >
                              <button
                                type="button"
                                className="history-result__preview"
                                disabled={!isViewable}
                                onClick={() => {
                                  const viewIndex = viewableResults.indexOf(result);
                                  if (viewIndex >= 0) setLightboxIndex(viewIndex);
                                }}
                              >
                                {isViewable && isDesktopRuntime() ? (
                                  <HistoryResultVisual
                                    src={toMediaSrc(result.finalPath)}
                                    finalPath={result.finalPath}
                                    mediaType={result.mediaType === "video" ? "video" : "image"}
                                    alt={`结果 ${index + 1}`}
                                  />
                                ) : (
                                  <span className="history-result__visual">
                                    <span className="history-result__missing">
                                      {SAVE_STATUS_LABELS[result.saveStatus] ?? result.saveStatus}
                                    </span>
                                  </span>
                                )}
                                <span className="history-result__facts">
                                  <span>
                                    {resultDisplayName(result) ??
                                      result.finalPath?.split(/[\\/]/).pop() ??
                                      `结果 ${result.resultIndex}`}
                                  </span>
                                  {result.mediaType !== "image" ? <span>
                                    结果 {index + 1} ·{" "}
                                    {result.mediaType === "text"
                                      ? "文本"
                                      : result.mediaType === "video"
                                        ? "视频"
                                        : result.mediaType === "audio" ? "音频" : "图片"}
                                    {formatBytes(result.byteSize)
                                      ? ` · ${formatBytes(result.byteSize)}`
                                      : ""}
                                  </span> : null}
                                  {!isViewable ? <span>
                                    {SAVE_STATUS_LABELS[result.saveStatus] ?? result.saveStatus}
                                  </span> : null}
                                </span>
                              </button>
                              {isViewable && restore ? <button type="button"
                                className="history-result__restore" disabled={restoreBusy}
                                onClick={() => {
                                  if (restoreBusyRef.current) return;
                                  restoreBusyRef.current = true; setRestoreBusy(true); setRestoreError(null);
                                  void restore().catch((error: unknown) => setRestoreError(error))
                                    .finally(() => { restoreBusyRef.current = false; setRestoreBusy(false); });
                                }}>恢复到画布</button> : null}
                              {isViewable && result.mediaType !== "image" ? (
                                <button
                                  type="button"
                                  className="history-result__reveal"
                                  aria-label="在文件夹中显示该结果"
                                  title="在文件夹中显示"
                                  onClick={() => {
                                    void revealDesktopItem(result.finalPath!).catch(
                                      () => undefined,
                                    );
                                  }}
                                >
                                  <Icon name="folder-open" aria-hidden="true" size="sm" />
                                </button>
                              ) : null}
                            </article>
                          );
                        })}
                      </div>
                    )}
                    {detail.results.some((result) => result.error != null) ? (
                      <div className="history-error-block">
                        <h4>结果保存错误</h4>
                        {detail.results
                          .filter((result) => result.error != null)
                          .map((result) => (
                            <HistoryDiagnostic
                              key={result.resultIndex}
                              label={`结果 ${result.resultIndex + 1} 保存失败`}
                              value={result.error}
                            />
                          ))}
                      </div>
                    ) : null}
                  </section>
                ) : null}

                {detail.finalError != null ? (
                  <section className="history-section history-section--error">
                    <h3>最终错误</h3>
                    <HistoryDiagnostic label="任务失败原因" value={detail.finalError} />
                  </section>
                ) : null}

                {attempts.length > 0 ? (
                  <section className="history-section">
                    <h3>执行过程（{attempts.length} 次尝试）</h3>
                    <ol className="history-attempts">
                      {attempts.map((attempt) => (
                        <li key={attempt.id} className={`history-attempt is-${attempt.outcome}`}>
                          <div className="history-attempt__head">
                            <span className="history-attempt__number">
                              #{attempt.attemptNumber}
                            </span>
                            <span className="history-attempt__phase">
                              {ATTEMPT_PHASE_LABELS[attempt.phase] ?? attempt.phase}
                            </span>
                            <span className={`history-attempt__outcome is-${attempt.outcome}`}>
                              {ATTEMPT_OUTCOME_LABELS[attempt.outcome] ?? attempt.outcome}
                            </span>
                          </div>
                          <span className="history-attempt__meta">
                            {formatDateTime(attempt.startedAt)}
                            {attempt.finishedAt != null && attempt.startedAt != null
                              ? ` · 用时 ${formatDuration(attempt.startedAt, attempt.finishedAt) ?? "--"}`
                              : ""}
                            {attempt.backoffMs != null
                              ? ` · 退避 ${Math.round(attempt.backoffMs / 1000)} 秒`
                              : ""}
                          </span>
                          {attempt.error != null ? (
                            <HistoryDiagnostic
                              label={`第 ${attempt.attemptNumber} 次尝试失败`}
                              value={attempt.error}
                            />
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </section>
                ) : null}

                {detail.calls.length > 0 ? (
                  <section className="history-section">
                    <h3>供应商调用（{detail.calls.length} 次）</h3>
                    <ul className="history-calls">
                      {detail.calls.map((call, index) => {
                        const failed = providerCallFailed(call);
                        const diagnosticValue =
                          call.runtimeError ??
                          call.rawResponse ??
                          (failed
                            ? {
                                kind: "http",
                                message: `供应商返回 HTTP ${call.httpStatus ?? "未知状态"}，但没有响应体。`,
                              }
                            : null);
                        return (
                          <li
                            key={call.id}
                            className={`history-call${failed ? " is-error" : " is-success"}`}
                          >
                            <details open={failed}>
                              <summary>
                                <Icon
                                  name="caret-right"
                                  className="history-disclosure__caret"
                                  aria-hidden="true"
                                  size="md"
                                />
                                <span className="history-call__index">调用 {index + 1}</span>
                                <span className="history-call__phase">
                                  {ATTEMPT_PHASE_LABELS[call.phase] ?? call.phase}
                                </span>
                                <span
                                  className={`history-call__status${failed ? " is-error" : " is-success"}`}
                                >
                                  {providerCallStatus(call)}
                                </span>
                                <span className="history-call__meta">
                                  {call.sentAt != null ? formatDateTime(call.sentAt) : "--"}
                                  {call.durationMs != null ? ` · ${call.durationMs} ms` : ""}
                                </span>
                              </summary>
                              <div className="history-call__body">
                                {failed && diagnosticValue != null ? (
                                  <HistoryDiagnostic
                                    label="供应商调用失败"
                                    value={diagnosticValue}
                                    httpStatus={call.httpStatus}
                                  />
                                ) : null}
                                <div className="history-call__payloads">
                                  <HistoryPayload label="请求参数" value={call.request} />
                                  <HistoryPayload
                                    label="响应头"
                                    value={call.responseHeaders}
                                    emptyText="（无响应头）"
                                  />
                                  <HistoryPayload
                                    label="供应商响应"
                                    value={call.rawResponse}
                                    emptyText="（无响应体）"
                                    open={failed && call.rawResponse != null}
                                  />
                                </div>
                              </div>
                            </details>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ) : null}
              </div>
            )}
          </div>
        </div>
      </section>

      {lightboxIndex != null && viewableResults.length > 0 ? (
        <HistoryLightbox
          results={viewableResults}
          index={Math.min(lightboxIndex, viewableResults.length - 1)}
          onIndexChange={setLightboxIndex}
          onClose={handleLightboxClose}
        />
      ) : null}

      {regenerateEditorTask != null ? (
        <RegenerateGenerationDialog
          key={regenerateEditorTask.summary.id}
          task={regenerateEditorTask}
          client={client}
          busy={regenerateBusy}
          error={regenerateError}
          onSubmit={submitRegenerate}
          onCancel={() => {
            if (regenerateBusy) return;
            setRegenerateEditorTask(null);
          }}
        />
      ) : null}
    </div>,
    document.body,
  );
}
