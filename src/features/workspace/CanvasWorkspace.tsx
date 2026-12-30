import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "../../lib/toast";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { usePartnerBuild } from "../../lib/canvasLicense";
import { useCanvasMcpEditor } from "./useCanvasMcpEditor";
import { createPromptContentModule } from "../../lib/promptContent";
import { ErrorAlert, type ErrorAlertNotice } from "../../components/ErrorAlert";
import {
  backendErrorMessage,
  formatRawBackendError,
  frontendLog,
  generalSettingsClient,
  isDesktopRuntime,
  windowCloseClient,
} from "../../lib/backend";
import {
  registerAppUpdateBeforeInstallFlush,
  setAutoDownloadUpdatesEnabled,
  startAutomaticAppUpdateChecks,
} from "../../lib/appUpdate";
import {
  canvasDocumentRepository,
  isCanvasDocumentRevisionConflict,
  readActiveCanvasId,
  writeActiveCanvasId,
} from "../canvas/canvasDocumentRepository";
import { CanvasStoreProvider, createCanvasState } from "../canvas/canvasStore";
import type {
  CanvasSessionHandle,
  CanvasSessionServices,
} from "../canvas/useCanvasDocumentPersistence";
import type { CanvasAssetDrawerTab } from "./CanvasAssetDrawer";
import { CanvasDeleteDialog } from "./CanvasDeleteDialog";
import { DesktopHomePage, type DesktopHomeTab } from "../home/DesktopHomePage";
import type { HomeComposerSubmitPayload } from "../home/DesktopHomePluginCatalog";
import {
  clearPendingPromptHandoff,
  loadPendingPromptHandoff,
  savePendingPromptHandoff,
} from "../home/promptHandoff";
import {
  findCanvasIdByImportPaths,
  recordImportSourceCanvas,
} from "../home/homeStorage";
import { clearCompletedProjectSession } from "../home/projectSessionState";
import type { GlobalSettingsSection } from "../settings/ProviderSettingsDialog";
import { pickCanvasUploadFiles } from "./canvasResourceUpload";
import type { CanvasDocumentV2 } from "../canvas/canvasStore";
import { canvasProjectClient, type ProjectLibrary } from "../canvas/canvasProjects";
import { captureCanvasNodes, pasteCanvasNodes } from "./canvasNodeClipboard";
import { openCreateStudio } from "../create/openCreateStudio";
import { reverseCanvasCatalogEvent } from "../create/createReverseCanvas";
import { listenForCreateToolCanvasRequests, receiveCreateToolCanvasOpen } from "../../lib/createToolCanvasBridge";
import { sendBoxMedia } from "../threeBox/boxCanvasBridge";
import { WorkspaceApp } from "./WorkspaceApp";
import { DesktopTabBar } from "./DesktopTabBar";
import { DeferredDialogFallback, ProviderSettingsDialog } from "./deferredDialogs";
import { CANVAS_ID, CANVAS_DOCUMENT_TITLE, DEFAULT_ZOOM } from "./workspaceModel";
import "./CanvasWorkspace.css";
import "../../styles/studio.css";
import "../../styles/libtv-canvas.css";

const ThreeBox = lazy(() => import("../threeBox/ThreeBox"));
const PROJECT_NAME_KEY = "canvas.workspace-name";
const DEFAULT_PROJECT_NAME = "未命名项目";
const OPEN_TABS_KEY = "canvas.desktop-open-tabs";

function readOpenTabIds(fallbackId: string): string[] {
  try {
    const raw = localStorage.getItem(OPEN_TABS_KEY);
    if (!raw) return [fallbackId];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [fallbackId];
    const ids = parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    return ids.length > 0 ? Array.from(new Set(ids)) : [fallbackId];
  } catch {
    return [fallbackId];
  }
}

function writeOpenTabIds(ids: readonly string[]): void {
  try {
    localStorage.setItem(OPEN_TABS_KEY, JSON.stringify(ids));
  } catch {
    // Ignore storage quota errors for transient tab strip persistence.
  }
}

function readProjectName() {
  try {
    return localStorage.getItem(PROJECT_NAME_KEY)?.trim() || DEFAULT_PROJECT_NAME;
  } catch {
    return DEFAULT_PROJECT_NAME;
  }
}

interface CanvasTab {
  readonly id: string;
  readonly name: string;
}

interface CanvasWorkspaceError extends ErrorAlertNotice {
  readonly retryClose: boolean;
}

/**
 * 关闭时保存的时间上限。
 *
 * 保存走的是一次本地 SQLite 写入，正常是毫秒级；5 秒已经足够宽裕。上限的
 * 意义是：**保存卡住不能让窗口永远关不掉**——那正是「点 ❌ 没反应、只能任务
 * 管理器杀进程」的用户体验。
 */
const CLOSE_FLUSH_TIMEOUT_MS = 5_000;

/**
 * 「保存卡住」与「保存失败」是两回事：
 *
 * - 卡住（超时）：应用已经不可用，继续留着窗口也救不回来 → 强制关窗；
 * - 失败（明确报错）：存档没写进去，但画布还在内存里 → 保留窗口让用户重试。
 */
class CloseFlushTimeoutError extends Error {
  constructor() {
    super("关闭时保存超时");
    this.name = "CloseFlushTimeoutError";
  }
}

/**
 * 给「保存后关闭」加一个时间上限。
 *
 * 超时**不会**取消底层保存（它可能还在写库），但那个 promise 的失败会被
 * `Promise.race` 接住，不会变成 unhandled rejection。
 */
async function withCloseFlushTimeout(work: Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const guard = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new CloseFlushTimeoutError()), CLOSE_FLUSH_TIMEOUT_MS);
  });
  try {
    await Promise.race([work, guard]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function CanvasWorkspace() {
  const partnerBuild = usePartnerBuild();
  const [projectName, setProjectName] = useState(readProjectName);
  const renameProject = useCallback((name: string) => {
    try {
      localStorage.setItem(PROJECT_NAME_KEY, name);
      setProjectName(name);
    } catch (failure) {
      toast.error("无法保存项目名称", { description: backendErrorMessage(failure) });
    }
  }, []);
  const [threeBoxOpen, setThreeBoxOpen] = useState(false);
  const [homeTab, setHomeTab] = useState<DesktopHomeTab | null>(() => {
    if (typeof window !== "undefined") {
      const surface = new URLSearchParams(window.location.search).get("surface");
      if (surface === "canvas") return null;
    }
    return "home";
  });
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [homeSettingsOpen, setHomeSettingsOpen] = useState(false);
  const [homeSettingsSection, setHomeSettingsSection] = useState<GlobalSettingsSection>("models");
  const [pendingTabTitle, setPendingTabTitle] = useState<string | null>(null);
  const [importConflict, setImportConflict] = useState<{
    readonly stage: "existing" | "trashed";
    readonly canvasId: string;
    readonly title: string;
    readonly paths: readonly string[];
  } | null>(null);
  const importConflictTitleId = useId();
  const homeSettingsTriggerRef = useRef<HTMLElement | null>(null);
  const openHomeSettings = useCallback((section: GlobalSettingsSection = "models") => {
    homeSettingsTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setHomeSettingsSection(typeof section === "string" ? section : "models");
    setHomeSettingsOpen(true);
  }, []);
  const closeHomeSettings = useCallback(() => {
    setHomeSettingsOpen(false);
    window.requestAnimationFrame(() => {
      const trigger = homeSettingsTriggerRef.current;
      if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    });
  }, []);
  const importConflictTrap = useModalFocusTrap({
    active: importConflict !== null,
    onEscape: () => {
      if (!busy) setImportConflict(null);
    },
  });
  const [homeLaunch, setHomeLaunch] = useState<{
    readonly id: string;
    readonly canvasId: string;
    readonly prompt?: string;
    readonly files?: readonly string[];
    readonly homePayload?: HomeComposerSubmitPayload;
  } | null>(null);
  const [initialCanvasId] = useState(() => {
    try {
      return readActiveCanvasId() ?? CANVAS_ID;
    } catch {
      return CANVAS_ID;
    }
  });
  const [canvases, setCanvases] = useState<readonly CanvasTab[]>([
    { id: initialCanvasId, name: CANVAS_DOCUMENT_TITLE },
  ]);
  const canvasNames = useRef<Map<string, string>>(undefined!);
  canvasNames.current ??= new Map([[initialCanvasId, CANVAS_DOCUMENT_TITLE]]);
  const [activeCanvasId, setActiveCanvasId] = useState(initialCanvasId);
  const [openTabIds, setOpenTabIds] = useState<readonly string[]>(() => readOpenTabIds(initialCanvasId));
  const ensureTabOpen = useCallback((id: string) => {
    setOpenTabIds((current) => {
      if (current.includes(id)) return current;
      const next = [...current, id];
      writeOpenTabIds(next);
      return next;
    });
  }, []);
  const updateOpenTabIds = useCallback((updater: (current: readonly string[]) => readonly string[]) => {
    setOpenTabIds((current) => {
      const next = updater(current);
      writeOpenTabIds(next);
      return next;
    });
  }, []);
  const [assetDrawerTab, setAssetDrawerTab] = useState<CanvasAssetDrawerTab | null>(null);
  const [assetSource, setAssetSource] = useState<{ readonly canvasId: string; readonly nodeId: string } | null>(null);
  const [featuresRequest, setFeaturesRequest] = useState(0);
  const activeId = useRef(initialCanvasId);
  const [visited, setVisited] = useState<readonly string[]>([initialCanvasId]);
  const sessions = useRef<Map<string, CanvasSessionHandle>>(undefined!);
  sessions.current ??= new Map();
  const [readyIds, setReadyIds] = useState<ReadonlySet<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const catalogRequest = useRef(0);
  const promptHandoffRequest = useRef(0);
  const loadedInitialCatalog = useRef(false);
  const persistedCanvases = useRef(new Set<string>());
  const [busy, setBusy] = useState(false);
  const mutation = useRef(false);
  const [closing, setClosing] = useState(false);
  const closeInProgress = useRef(false);
  const requestWindowClose = useRef<(() => Promise<void>) | null>(null);
  // 存原始错误对象：摘要、展开与复制统一交给 ErrorAlert，界面不再自己拼 JSON。
  const [error, setError] = useState<CanvasWorkspaceError | null>(null);
  const [deleteTargets, setDeleteTargets] = useState<readonly CanvasTab[] | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const focusActivatedTab = useRef(false);

  /**
   * 记录一次失败：原始 payload 只进日志，界面上交给 ErrorAlert 出人话摘要。
   *
   * 以前这里直接把 `formatRawBackendError` 的结果拼进文案，用户看到的是一坨
   * `{"details":null,"kind":"validation",…}`；现在调用点只负责递原始错误对象。
   */
  const showFailure = useCallback((failure: unknown, label?: string, retryClose = false) => {
    frontendLog("error", `[canvas] ${label ?? "操作失败"}：${formatRawBackendError(failure)}`);
    setError({ label, error: failure, retryClose });
  }, []);

  useEffect(() => {
    if (
      !focusActivatedTab.current ||
      !readyIds.has(activeCanvasId) ||
      loading ||
      busy ||
      deleteTargets !== null
    ) {
      return;
    }
    focusActivatedTab.current = false;
    document.getElementById(`canvas-tab-${activeCanvasId}`)?.focus();
  }, [activeCanvasId, readyIds, loading, busy, deleteTargets]);

  const services = useMemo<CanvasSessionServices>(
    () => ({
      register: (id, handle) => {
        sessions.current.set(id, handle);
        setReadyIds((current) => {
          const ready = handle.isReady();
          if (current.has(id) === ready) return current;
          const next = new Set(current);
          if (ready) next.add(id);
          else next.delete(id);
          return next;
        });
        return () => {
          sessions.current.delete(id);
        };
      },
      getTitle: (id) => canvasNames.current.get(id) ?? CANVAS_DOCUMENT_TITLE,
      titleLoaded: (id, title) => {
        canvasNames.current.set(id, title);
        setCanvases((current) =>
          current.map((canvas) => (canvas.id === id ? { id, name: title } : canvas)),
        );
      },
      recoverySaved: (id, title) => {
        canvasNames.current.set(id, title);
        setCanvases((current) =>
          current.some((canvas) => canvas.id === id) ? current : [...current, { id, name: title }],
        );
        toast.success("已保留未保存的画布改动", {
          description: `可在画布列表打开「${title}」。`,
        });
      },
    }),
    [],
  );

  const activate = useCallback((id: string) => {
    focusActivatedTab.current = true;
    activeId.current = id;
    setVisited((current) => (current.includes(id) ? current : [...current, id]));
    setActiveCanvasId(id);
    ensureTabOpen(id);
    try {
      writeActiveCanvasId(id);
    } catch (failure) {
      // toast 的描述是人话摘要；原始 payload 只进日志。
      frontendLog("error", `[canvas] 无法记住当前画布：${formatRawBackendError(failure)}`);
      toast.error("无法记住当前画布", { description: backendErrorMessage(failure) });
    }
  }, [ensureTabOpen]);

  const loadCatalog = useCallback(async () => {
    const request = ++catalogRequest.current;
    try {
      const records = await canvasDocumentRepository.list();
      if (request !== catalogRequest.current) return;
      const tabs = [...records]
        .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
        .map((record) => ({ id: record.id, name: record.title }));
      if (!loadedInitialCatalog.current && activeId.current === initialCanvasId &&
          !tabs.some((canvas) => canvas.id === initialCanvasId) && isDesktopRuntime()) {
        // 文档列表会过滤回收站，也可能缺少尚未保存的空白画布。向项目库确认后才换掉旧入口。
        const library = await canvasProjectClient.list().catch(() => null);
        if (request !== catalogRequest.current) return;
        const trashed = library?.projects.some((project) => project.id === initialCanvasId && project.trashedAt !== null);
        if (trashed && activeId.current === initialCanvasId) {
          sessions.current.get(initialCanvasId)?.checkpointDraft();
          setVisited((current) => current.filter((id) => id !== initialCanvasId));
          activate(`canvas-${crypto.randomUUID()}`);
        }
      }
      loadedInitialCatalog.current = true;
      persistedCanvases.current = new Set(records.map(record => record.id));
      const currentId = activeId.current;
      if (!tabs.some((canvas) => canvas.id === currentId)) {
        tabs.unshift({
          id: currentId,
          name: canvasNames.current.get(currentId) ?? CANVAS_DOCUMENT_TITLE,
        });
      }
      for (const canvas of tabs) canvasNames.current.set(canvas.id, canvas.name);
      setCanvases(tabs);
      const validIds = new Set(tabs.map((canvas) => canvas.id));
      updateOpenTabIds((current) => {
        const kept = current.filter((id) => validIds.has(id));
        if (kept.length > 0) return kept;
        return validIds.has(currentId) ? [currentId] : [];
      });
      setCatalogRevision(current => current + 1);
      setError(null);
    } catch (failure) {
      if (request === catalogRequest.current) showFailure(failure, "读取画布列表失败");
    } finally {
      if (request === catalogRequest.current) setLoading(false);
    }
  }, [activate, initialCanvasId, showFailure]);

  useEffect(() => {
    // The catalog is external storage; results update the tab list after the read completes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadCatalog();
  }, [loadCatalog]);

  // 首页提交先落 IndexedDB；应用重载后恢复未消费的交接并自动进入目标画布。
  useEffect(() => {
    if (loading || !loadedInitialCatalog.current) return;
    const request = ++promptHandoffRequest.current;
    void loadPendingPromptHandoff()
      .then((pending) => {
        if (!pending || request !== promptHandoffRequest.current) return;
        if (!persistedCanvases.current.has(pending.canvasId)) {
          void clearPendingPromptHandoff(pending.id).catch(() => undefined);
          return;
        }
        activate(pending.canvasId);
        setHomeTab(null);
        setHomeLaunch({
          id: pending.id,
          canvasId: pending.canvasId,
          ...(pending.payload.prompt ? { prompt: pending.payload.prompt } : {}),
          homePayload: pending.payload,
        });
      })
      .catch((failure: unknown) => {
        frontendLog("warn", `[canvas] 读取首页交接失败：${formatRawBackendError(failure)}`);
      });
  }, [activate, loading]);

  const flushAll = useCallback(async (mode: "save" | "close" = "save") => {
    const results = await Promise.allSettled(
      [...sessions.current].map(async ([id, session]) => {
        if (mode === "close") {
          const recoveryId = await session.flushForClose();
          return id === activeId.current ? recoveryId : null;
        }
        await session.flushPending();
        return null;
      }),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;

    const activeRecovery = results.find((result) => result.status === "fulfilled" && result.value);
    if (activeRecovery?.status === "fulfilled" && activeRecovery.value) {
      try {
        writeActiveCanvasId(activeRecovery.value);
      } catch (failure) {
        frontendLog("warn", `[canvas] 无法记住恢复副本：${formatRawBackendError(failure)}`);
      }
    }
  }, []);

  useEffect(() => {
    const unregister = registerAppUpdateBeforeInstallFlush(async () => {
      const activeSession = sessions.current.get(activeId.current);
      if (!activeSession?.isReady()) throw new Error("当前画布尚未加载完成，已暂停安装更新。");
      await flushAll();
    });
    return () => {
      unregister();
    };
  }, [flushAll]);

  const activeCanvasReady = readyIds.has(activeCanvasId);
  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let disposed = false;
    let stopChecks: (() => void) | undefined;
    void generalSettingsClient
      .get()
      .then((settings) => {
        if (!disposed) setAutoDownloadUpdatesEnabled(settings.autoDownloadUpdates);
      })
      .catch(() => undefined)
      .finally(() => {
        if (disposed || partnerBuild || !activeCanvasReady || process.env.NODE_ENV !== "production") {
          return;
        }
        stopChecks = startAutomaticAppUpdateChecks();
      });
    return () => {
      disposed = true;
      stopChecks?.();
    };
  }, [activeCanvasReady, partnerBuild]);

  useEffect(() => {
    const flush = () => {
      if (closeInProgress.current) return;
      for (const session of sessions.current.values()) session.checkpointDraft();
      void flushAll().catch(() => undefined);
    };
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("beforeunload", flush);
    };
  }, [flushAll]);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        if (disposed) return;
        const appWindow = getCurrentWindow();
        const stop = await appWindow.onCloseRequested(async (event) => {
          event.preventDefault();
          if (closeInProgress.current) return;
          closeInProgress.current = true;
          setClosing(true);
          frontendLog("info", "[canvas] 收到关闭请求，检查未保存的改动");
          let saved = false;
          let destroyed = false;
          try {
            try {
              await withCloseFlushTimeout(flushAll("close"));
              saved = true;
            } catch (failure) {
              if (!(failure instanceof CloseFlushTimeoutError)) {
                // The live window still has edits that could not be written.
                await windowCloseClient.cancelForcedClose().catch(() => undefined);
                await appWindow.show().catch(() => undefined);
                showFailure(failure, "画布保存失败，窗口保持打开", true);
                return;
              }
              frontendLog("error", `[canvas] 关闭时保存超时（${CLOSE_FLUSH_TIMEOUT_MS}ms），强制关闭窗口`);
            }

            const action = await windowCloseClient.completeClose();
            if (action === "hidden") {
              frontendLog("info", "[canvas] 主窗口已收进系统托盘");
              return;
            }
            if (action === "quit") {
              destroyed = true;
              return;
            }
            await appWindow.destroy();
            destroyed = true;
          } catch (failure) {
            // A failed Tauri destroy can leave the native close usable once the JS listener is gone.
            unlisten?.();
            unlisten = undefined;
            requestWindowClose.current = null;
            showFailure(
              failure,
              saved
                ? "关闭失败，画布已保存，请再点一次系统关闭按钮"
                : "关闭失败，画布可能未保存，请再点一次系统关闭按钮",
            );
          } finally {
            if (!destroyed) {
              closeInProgress.current = false;
              setClosing(false);
            }
          }
        });
        if (disposed) stop();
        else {
          unlisten = stop;
          requestWindowClose.current = () => appWindow.close();
        }
      })
      .catch((failure: unknown) => {
        showFailure(failure, "注册关闭保存失败");
      });
    return () => {
      disposed = true;
      unlisten?.();
      requestWindowClose.current = null;
    };
  }, [flushAll, showFailure]);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let stopped = false;
    const listeners: (() => void)[] = [];
    const register = (unlisten: () => void) => { if (stopped) unlisten(); else listeners.push(unlisten); };
    void import("@tauri-apps/api/event").then(({ listen }) =>
      listen(reverseCanvasCatalogEvent, () => { void loadCatalog(); })).then(register).catch(showFailure);
    listeners.push(listenForCreateToolCanvasRequests(failure => showFailure(failure, "注册画布窗口请求失败")));
    return () => { stopped = true; for (const stop of listeners) stop(); };
  }, [loadCatalog, showFailure]);

  useEffect(() => {
    if (!isDesktopRuntime() || loading || !activeCanvasReady || busy || closing || deleteTargets !== null) return;
    let stopped = false;
    const stop = receiveCreateToolCanvasOpen(async id => {
      if (stopped || mutation.current || closeInProgress.current) return false;
      const origin = activeId.current;
      const record = await canvasDocumentRepository.get(id);
      const current = sessions.current.get(origin);
      if (!current?.isReady()) return false;
      await current.flushPending();
      if (stopped || mutation.current || closeInProgress.current || activeId.current !== origin) return false;
      canvasNames.current.set(id, record.title);
      setCanvases(current => current.some(tab => tab.id === id) ? current : [...current, { id, name: record.title }]);
      activate(id);
      setHomeTab(null);
      return true;
    });
    return () => { stopped = true; stop(); };
  }, [activeCanvasId, activeCanvasReady, activate, busy, closing, deleteTargets, loading]);

  const mutate = async (action: () => Promise<void>) => {
    if (mutation.current) throw new Error("请等待当前画布操作完成。");
    mutation.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
    } finally {
      mutation.current = false;
      setBusy(false);
    }
  };

  const runMutation = (action: () => Promise<void>) => {
    if (mutation.current) return;
    void mutate(action).catch((failure: unknown) => showFailure(failure));
  };

  const flushActive = async (keepEmpty = false) => {
    const session = sessions.current.get(activeCanvasId);
    if (!session) throw new Error("当前画布尚未加载完成。");
    await session.flushPending();
    if (keepEmpty && !persistedCanvases.current.has(activeCanvasId)) {
      await session.flush();
      persistedCanvases.current.add(activeCanvasId);
    }
  };

  const selectCanvas = (id: string) => {
    if (id === activeCanvasId || !canvases.some((canvas) => canvas.id === id)) return;
    runMutation(async () => {
      await flushActive(true);
      activate(id);
    });
  };
  const showAssetSource = (canvasId: string, nodeId: string) => {
    if (mutation.current || !canvases.some(canvas => canvas.id === canvasId)) return false;
    if (canvasId === activeCanvasId) setAssetSource({ canvasId, nodeId });
    else runMutation(async () => {
      await flushActive(true);
      setAssetSource({ canvasId, nodeId });
      activate(canvasId);
    });
    return true;
  };

  const saveNewCanvas = async (name: string, document: CanvasDocumentV2, folderId: string | null = null, open = true) => {
    const canvas = { id: `canvas-${crypto.randomUUID()}`, name };
    await canvasDocumentRepository.save({ id: canvas.id, title: name, document });
    persistedCanvases.current.add(canvas.id);
    canvasNames.current.set(canvas.id, name);
    setCanvases((current) => [...current, canvas]);
    setCatalogRevision(current => current + 1);
    if (folderId !== null) {
      try {
        await canvasProjectClient.change({ kind: "move", canvasId: canvas.id, folderId });
      } catch (failure) {
        throw new Error(`「${name}」已保存到根目录。移至文件夹失败：${backendErrorMessage(failure)}`, { cause: failure });
      }
    }
    if (open) activate(canvas.id);
    return canvas.id;
  };

  const saveBlankCanvas = async (folderId: string | null = null, preferredTitle?: string) => {
    // 首页创建独立项目时只保存上张画布的待保存编辑。保留空白标签是画布内新建的行为。
    if (sessions.current.has(activeCanvasId)) await flushActive(homeTab === null);
    let name = preferredTitle?.trim() || "";
    if (!name) {
      let number = canvases.length + 1;
      while (canvases.some((canvas) => canvas.name === `画布 ${number}`)) number += 1;
      name = `画布 ${number}`;
    }
    return saveNewCanvas(name, createCanvasState(DEFAULT_ZOOM).commands.snapshotV2({}), folderId);
  };

  const createCanvas = () => runMutation(async () => { await saveBlankCanvas(); });

  const duplicateProject = (project: Pick<ProjectLibrary["projects"][number], "id" | "title"> & { folderId?: string | null }, open = false) => mutate(async () => {
    if (open) await flushActive(true);
    if (project.id !== activeCanvasId || !open) await sessions.current.get(project.id)?.flushPending();
    const record = await canvasDocumentRepository.get(project.id);
    const from = createCanvasState(DEFAULT_ZOOM);
    const restored = from.commands.restoreDocument(record.document);
    if (!restored.ok) throw new Error(`画布存档无法读取：${restored.issues.join("；")}`);
    const prompts = createPromptContentModule();
    const restoredPrompts = prompts.restoreAll(restored.promptContents);
    if (!restoredPrompts.ok) throw new Error("副本的提示词无法读取，请检查原画布存档。");
    const keys = new Set<string>();
    for (const nodes of Object.values(from.getSnapshot().nodes)) {
      for (const node of nodes) keys.add(node.key);
    }
    const captured = captureCanvasNodes(from.commands.snapshotV2(prompts.snapshotAll(keys)), keys);
    const pasted = pasteCanvasNodes(captured, { x: 0, y: 0 }, entry => `${entry.type}-${crypto.randomUUID()}`);
    const copy = createCanvasState(DEFAULT_ZOOM);
    if (pasted.nodes.length) {
      const inserted = copy.commands.insertSubgraph(pasted.nodes, pasted.edges, { groups: pasted.groups });
      if (inserted !== "applied") throw new Error("无法将节点写入副本。");
    }
    copy.commands.setView(restored.view);
    const prefix = project.title + " 副本";
    let name = prefix;
    const names = new Set(canvasNames.current.values());
    for (let number = 2; names.has(name); number += 1) name = `${prefix} ${number}`;
    const folderId = project.folderId === undefined && isDesktopRuntime()
      ? (await canvasProjectClient.list()).projects.find(item => item.id === project.id)?.folderId : project.folderId;
    await saveNewCanvas(name, copy.commands.snapshotV2(pasted.promptContents), folderId ?? null, open);
    toast.success(open ? "已创建画布副本" : "已创建项目副本", {
      ...(captured.skippedPendingOutputs ? { description: `跳过 ${captured.skippedPendingOutputs} 个尚未保存的产物。` } : {}),
    });
  });

  const createNewCanvasFromLocalPaths = async (paths: readonly string[]) => {
    const firstName = paths[0]?.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "").trim();
    const title = firstName || "本地文件项目";
    setPendingTabTitle(title);
    try {
      await mutate(async () => {
        const canvasId = await saveBlankCanvas(null, title);
        recordImportSourceCanvas(paths, canvasId);
        setHomeLaunch({ id: crypto.randomUUID(), canvasId, files: paths });
        setHomeTab(null);
      });
    } finally {
      setPendingTabTitle(null);
    }
  };

  const createCanvasWithLocalFiles = async () => {
    if (!isDesktopRuntime()) {
      toast.info("导入本地文件创作需在桌面端运行");
      return;
    }
    const paths = await pickCanvasUploadFiles();
    if (!paths.length) return;
    // 对齐 LibTV `mod_452437`：检测本地文件组是否已关联既有项目（活跃或位于回收站），触发二级冲突/恢复弹窗。
    const matchedId = findCanvasIdByImportPaths(paths);
    if (matchedId) {
      try {
        const lib = await canvasProjectClient.list();
        const found = lib.projects.find((item) => item.id === matchedId);
        if (found) {
          setImportConflict({
            stage: found.trashedAt === null ? "existing" : "trashed",
            canvasId: found.id,
            title: found.title.trim() || "未命名",
            paths,
          });
          return;
        }
      } catch {
        // 无法读取项目库时直接按新项目导入。
      }
    }
    await createNewCanvasFromLocalPaths(paths);
  };

  const submitCreativePromptFromHome = async (payload: HomeComposerSubmitPayload) => {
    await mutate(async () => {
      const seedFromPrompt = payload.prompt.replace(/\s+/g, " ").trim().slice(0, 20);
      const seedFromAttachment = payload.attachments[0]?.label?.replace(/\.[^.]+$/, "").trim().slice(0, 20);
      const seedFromPlugin = payload.plugins[0]?.displayLabel ?? payload.plugins[0]?.label;
      const titleSeed =
        seedFromPrompt ||
        seedFromAttachment ||
        seedFromPlugin ||
        (payload.skillAssistant
          ? payload.editSkill
            ? `编辑技能 · ${payload.editSkill.name}`
            : "技能助手"
          : "未命名项目");
      const canvasId = await saveBlankCanvas(null, titleSeed);
      const launch = {
        id: crypto.randomUUID(),
        canvasId,
        ...(payload.prompt ? { prompt: payload.prompt } : {}),
        homePayload: payload,
      };
      try {
        await savePendingPromptHandoff({ id: launch.id, canvasId: launch.canvasId, payload });
      } catch (failure) {
        frontendLog("warn", `[canvas] 无法持久化首页交接：${formatRawBackendError(failure)}`);
      }
      setHomeLaunch(launch);
      setHomeTab(null);
    });
  };

  const showCreateStudio = useCallback(() => {
    void openCreateStudio().catch((failure: unknown) => {
      frontendLog("error", `[canvas] 无法打开创作台：${formatRawBackendError(failure)}`);
      toast.error("无法打开创作台", { description: backendErrorMessage(failure) });
    });
  }, []);

  const persistCanvasName = async (id: string, title: string) => {
    const name = title.trim();
    if (!name || canvasNames.current.get(id) === name) return;
    const session = sessions.current.get(id);
    if (session && !session.isReady()) throw new Error("请等待画布读取完成后再重命名。");
    // Background autosaves must use the requested name, including retries.
    canvasNames.current.set(id, name);
    setCanvases((current) => current.map((canvas) => (canvas.id === id ? { id, name } : canvas)));
    if (session) await session.flush(name);
    else await canvasDocumentRepository.rename(id, name);
    setCatalogRevision(current => current + 1);
  };

  const renameCanvas = (id: string, title: string) => {
    if (!title.trim() || canvasNames.current.get(id) === title.trim()) return;
    // The switcher is disabled while the asynchronous save owns the mutation.
    // Restore focus after that save, when the active canvas chip is enabled again.
    focusActivatedTab.current = true;
    runMutation(() => persistCanvasName(id, title));
  };

  const confirmDelete = () => {
    if (!deleteTargets?.length) return;
    const targets = deleteTargets;
    const targetIds = new Set(targets.map(target => target.id));
    runMutation(async () => {
      setDeleteError(null);
      const prepared = new Set<CanvasSessionHandle>();
      let replacement: CanvasTab | undefined;
      let preferenceChanged = false;
      try {
        for (const target of targets) {
          const session = sessions.current.get(target.id);
          if (session) {
            try {
              await session.flushPending();
              prepared.add(session);
              await session.prepareDelete();
            } catch (failure) {
              throw new Error(`「${target.name}」${backendErrorMessage(failure)}`, { cause: failure });
            }
          } else if (target.id === activeId.current) {
            throw new Error("当前画布尚未加载完成。");
          }
        }
        const index = canvases.findIndex(canvas => canvas.id === activeId.current);
        const remaining = canvases.filter(canvas => !targetIds.has(canvas.id));
        let next = remaining.find(canvas => canvas.id === activeId.current)
          ?? canvases.slice(index + 1).find(canvas => !targetIds.has(canvas.id)) ?? remaining.at(-1);
        if (!next) {
          replacement = {
            id: `canvas-${crypto.randomUUID()}`,
            name: CANVAS_DOCUMENT_TITLE,
          };
          await canvasDocumentRepository.save({
            id: replacement.id,
            title: replacement.name,
            document: createCanvasState(DEFAULT_ZOOM).commands.snapshotV2({}),
          });
          next = replacement;
        }
        // Remember the surviving canvas first so a restart cannot recreate the deleted ID.
        writeActiveCanvasId(next.id);
        preferenceChanged = true;
        if (isDesktopRuntime()) {
          await canvasProjectClient.change({ kind: "trash_many", canvasIds: [...targetIds] });
        } else {
          await canvasDocumentRepository.delete(targets[0]!.id);
        }
        // An in-flight catalog read may still include the just-trashed canvases.
        catalogRequest.current += 1;
        for (const id of targetIds) {
          canvasNames.current.delete(id);
          sessions.current.delete(id);
        }
        if (replacement) canvasNames.current.set(replacement.id, replacement.name);
        setReadyIds(current => new Set([...current].filter(id => !targetIds.has(id))));
        setCanvases((current) => [
          ...current.filter((canvas) => !targetIds.has(canvas.id)),
          ...(replacement ? [replacement] : []),
        ]);
        updateOpenTabIds((current) => current.filter((id) => !targetIds.has(id)));
        setVisited(current => current.filter(id => !targetIds.has(id)));
        activate(next.id);
        setDeleteTargets(null);
        if (targetIds.size > 1) toast.success(`已将 ${targetIds.size} 张画布移入回收站`);
        await loadCatalog();
      } catch (failure) {
        // 删除确认弹窗只接受字符串：这里存人话摘要，原始 payload 走日志。
        frontendLog("error", `[canvas] 删除画布失败：${formatRawBackendError(failure)}`);
        const messages = [`删除失败：${backendErrorMessage(failure)}`];
        let retainReplacement = false;
        if (preferenceChanged) {
          try {
            writeActiveCanvasId(activeId.current);
          } catch (restoreFailure) {
            retainReplacement = true;
            frontendLog(
              "error",
              `[canvas] 恢复当前画布记录失败：${formatRawBackendError(restoreFailure)}`,
            );
            messages.push(`恢复当前画布记录失败：${backendErrorMessage(restoreFailure)}`);
          }
        }
        for (const session of prepared) session.resumeAfterDeleteFailure();
        if (replacement) {
          try {
            // The persisted active ID must never point at a replacement we also removed.
            if (!retainReplacement) await canvasDocumentRepository.delete(replacement.id);
          } catch (cleanupFailure) {
            retainReplacement = true;
            frontendLog(
              "error",
              `[canvas] 清理空白画布失败：${formatRawBackendError(cleanupFailure)}`,
            );
            messages.push(`清理空白画布失败：${backendErrorMessage(cleanupFailure)}`);
          }
          if (retainReplacement) {
            const retained = replacement;
            canvasNames.current.set(retained.id, retained.name);
            setCanvases((current) => [...current, retained]);
            messages.push("新建的空白画布已保留。");
          }
        }
        setDeleteError(messages.join("\n"));
      }
    });
  };

  function requestCanvasTrashMany(ids: readonly string[]) {
    if (mutation.current) return;
    const selected = new Set(ids);
    const targets = canvases.filter(canvas => selected.has(canvas.id));
    if (targets.length === 0 || targets.length !== selected.size) return;
    setDeleteError(null);
    setDeleteTargets(targets);
  }

  function requestCanvasTrash(id: string) {
    requestCanvasTrashMany([id]);
  }

  const openDesktopTabs = useMemo(() => {
    const byId = new Map(canvases.map((canvas) => [canvas.id, canvas]));
    return openTabIds
      .map((id) => byId.get(id))
      .filter((canvas): canvas is CanvasTab => canvas !== undefined);
  }, [canvases, openTabIds]);

  const handleGoHome = useCallback(() => {
    void flushAll().catch(() => undefined);
    setHomeTab("home");
  }, [flushAll]);

  const handleSelectDesktopTab = (id: string) => {
    if (!canvases.some((canvas) => canvas.id === id)) return;
    clearCompletedProjectSession(id);
    if (id === activeCanvasId) {
      ensureTabOpen(id);
      setHomeTab(null);
      return;
    }
    runMutation(async () => {
      if (sessions.current.has(activeCanvasId)) await flushActive(homeTab === null);
      activate(id);
      setHomeTab(null);
    });
  };

  const openProjectById = useCallback(
    async (id: string) => {
      clearCompletedProjectSession(id);
      await mutate(async () => {
        if (id !== activeCanvasId) {
          if (sessions.current.has(activeCanvasId)) await flushActive();
          if (!canvasNames.current.has(id)) await loadCatalog();
          if (!canvasNames.current.has(id)) throw new Error("项目已移除，请刷新项目列表。");
          activate(id);
        } else {
          ensureTabOpen(id);
        }
        setHomeTab(null);
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activeCanvasId, activate, ensureTabOpen, loadCatalog],
  );

  const handleRefreshDesktopTab = (id: string) => {
    runMutation(async () => {
      await sessions.current.get(id)?.flushPending();
      await loadCatalog();
      setCatalogRevision((current) => current + 1);
      toast.success("已刷新项目状态");
    });
  };

  const handleCloseDesktopTab = (id: string) => {
    runMutation(async () => {
      await sessions.current.get(id)?.flushPending();
      const index = openTabIds.indexOf(id);
      const remaining = openTabIds.filter((tabId) => tabId !== id);
      updateOpenTabIds(() => remaining);
      if (homeTab === null && id === activeCanvasId) {
        const nextId = remaining[index] ?? remaining[index - 1];
        if (nextId && canvases.some((canvas) => canvas.id === nextId)) {
          activate(nextId);
        } else {
          setHomeTab("home");
        }
      }
    });
  };

  const handleCloseOtherDesktopTabs = (keepId: string) => {
    runMutation(async () => {
      await flushAll();
      updateOpenTabIds((current) => (current.includes(keepId) ? [keepId] : [keepId]));
      if (homeTab === null && activeCanvasId !== keepId && canvases.some((canvas) => canvas.id === keepId)) {
        activate(keepId);
      }
    });
  };

  const handleMoveDesktopTab = useCallback(
    (sourceId: string, targetIndex: number) => {
      updateOpenTabIds((current) => {
        const from = current.indexOf(sourceId);
        if (from < 0 || from === targetIndex) return current;
        const next = [...current];
        const [moved] = next.splice(from, 1);
        if (!moved) return current;
        const clamped = Math.max(0, Math.min(targetIndex, next.length));
        next.splice(clamped, 0, moved);
        return next;
      });
    },
    [updateOpenTabIds],
  );

  const handleNewDesktopTab = () => {
    setPendingTabTitle("新建项目");
    runMutation(async () => {
      try {
        await saveBlankCanvas(null);
        setHomeTab(null);
      } finally {
        setPendingTabTitle(null);
      }
    });
  };

  const handleDuplicateDesktopTab = (id: string) => {
    const target = canvases.find((canvas) => canvas.id === id);
    if (!target) return;
    void duplicateProject({ id, title: target.name }, true)
      .then(() => setHomeTab(null))
      .catch(showFailure);
  };

  const canCloseWithRecovery = isDesktopRuntime() && isCanvasDocumentRevisionConflict(error?.error);
  const retryClosing = error?.retryClose || canCloseWithRecovery;

  useCanvasMcpEditor({
    currentId: homeTab === null ? activeCanvasId : null,
    busy: loading || busy || closing || deleteTargets !== null || threeBoxOpen,
    session: id => sessions.current.get(id),
    open: id => mutate(async () => {
      const record = (await canvasDocumentRepository.list()).find(item => item.id === id);
      if (!record) throw new Error("找不到画布，请重新调用 canvas_list。");
      await sessions.current.get(activeId.current)?.flushPending();
      canvasNames.current.set(id, record.title);
      persistedCanvases.current.add(id);
      setCanvases(current => current.some(tab => tab.id === id) ? current : [...current, { id, name: record.title }]);
      activate(id);
      setHomeTab(null);
    }),
    rename: (id, name) => mutate(() => persistCanvasName(id, name)),
    duplicate: id => duplicateProject({ id, title: services.getTitle(id) }, true),
  });

  return (
    <div className="multi-canvas-workspace" inert={closing} aria-busy={closing || undefined}>
      <DesktopTabBar
        tabs={openDesktopTabs}
        allProjects={canvases}
        activeTabId={activeCanvasId}
        homeActive={homeTab !== null}
        busy={loading || busy}
        inert={deleteTargets !== null || threeBoxOpen || homeSettingsOpen || importConflict !== null}
        pendingTabTitle={pendingTabTitle}
        onGoHome={handleGoHome}
        onSelectTab={handleSelectDesktopTab}
        onOpenProject={(id) => {
          void openProjectById(id).catch((failure: unknown) => showFailure(failure));
        }}
        onCloseTab={handleCloseDesktopTab}
        onCloseOtherTabs={handleCloseOtherDesktopTabs}
        onNewTab={handleNewDesktopTab}
        onRenameTab={renameCanvas}
        onDuplicateTab={handleDuplicateDesktopTab}
        onRefreshTab={handleRefreshDesktopTab}
        onMoveTab={handleMoveDesktopTab}
        onOpenSettings={openHomeSettings}
        onCloseWindow={() => {
          void requestWindowClose.current?.().catch((failure: unknown) => {
            showFailure(failure, "关闭窗口失败", true);
          });
        }}
      />
      <div className="multi-canvas-workspace__body">
      <div
        className="canvas-session-panel"
        role="tabpanel"
        id={`canvas-panel-${activeCanvasId}`}
        aria-labelledby={`canvas-tab-${activeCanvasId}`}
        inert={homeTab !== null || deleteTargets !== null || threeBoxOpen}
      >
        {visited.map((id) => (
          <CanvasStoreProvider key={id} initialZoom={DEFAULT_ZOOM}>
            <WorkspaceApp
              canvasId={id}
              active={homeTab === null && id === activeCanvasId}
              services={services}
              canvasCatalog={canvases}
              onSelectCanvas={selectCanvas}
              onCreateCanvas={createCanvas}
              projectName={projectName}
              featuresRequest={featuresRequest}
              homeLaunchRequest={homeLaunch?.canvasId === id ? homeLaunch : null}
              onHomeLaunchHandled={handledId => {
                void clearPendingPromptHandoff(handledId).catch(() => undefined);
                setHomeLaunch(current => current?.id === handledId ? null : current);
              }}
              assetDrawerTab={assetDrawerTab}
              onAssetDrawerTabChange={setAssetDrawerTab}
              assetSourceNodeId={assetSource?.canvasId === id ? assetSource.nodeId : null}
              onShowAssetSource={showAssetSource}
              onAssetSourceShown={() => setAssetSource(current => current?.canvasId === id ? null : current)}
              canvasNavigation={id === activeCanvasId ? {
                canvases, activeCanvasId, projectName, onRenameProject: renameProject,
                busy: loading || busy || deleteTargets !== null || !readyIds.has(activeCanvasId),
                onSelect: selectCanvas, onCreate: createCanvas, onRename: renameCanvas,
                onOpenHome: () => {
                  void flushAll().catch(() => undefined);
                  setHomeTab("home");
                },
                onOpenProjects: () => {
                  void flushAll().catch(() => undefined);
                  setHomeTab("projects");
                },
                onOpenThreeBox: () => setThreeBoxOpen(true),
                onDuplicate: id => {
                  const canvas = canvases.find(item => item.id === id);
                  if (canvas) void duplicateProject({ id, title: canvas.name }, true).catch(showFailure);
                },
                onDelete: requestCanvasTrash,
                ...(isDesktopRuntime() ? { onDeleteMany: requestCanvasTrashMany } : {}),
                onOpenCreateStudio: showCreateStudio,
              } : null}
            />
          </CanvasStoreProvider>
        ))}
      </div>
      {homeTab !== null ? (
        <DesktopHomePage
          activeTab={homeTab}
          onTabChange={setHomeTab}
          covered={deleteTargets !== null || threeBoxOpen || homeSettingsOpen || importConflict !== null}
          catalogRevision={catalogRevision}
          onOpenProject={openProjectById}
          onCreateProject={async (folderId) => {
            setPendingTabTitle("新建项目");
            try {
              await mutate(async () => {
                await saveBlankCanvas(folderId ?? null);
                setHomeTab(null);
              });
            } finally {
              setPendingTabTitle(null);
            }
          }}
          onCreateWithLocalFiles={createCanvasWithLocalFiles}
          onSubmitCreativePrompt={submitCreativePromptFromHome}
          onDuplicateProject={(project) => duplicateProject(project)}
          onRenameProject={(id, name) => mutate(() => persistCanvasName(id, name))}
          onTrashProject={requestCanvasTrash}
          onRestoredProjects={loadCatalog}
          onOpenAssetDrawer={() => {
            setHomeTab(null);
            setAssetDrawerTab("assets");
          }}
          onOpenStudio={showCreateStudio}
          onOpenThreeBox={() => setThreeBoxOpen(true)}
          onOpenCanvasTools={() => {
            setHomeTab(null);
            setFeaturesRequest((current) => current + 1);
          }}
          onOpenSettings={openHomeSettings}
        />
      ) : null}
      </div>
      {importConflict
        ? createPortal(
            <div
              className="desktop-home-modal-backdrop"
              onClick={(event) => {
                if (event.target === event.currentTarget && !busy) setImportConflict(null);
              }}
            >
              <section
                ref={importConflictTrap.ref}
                {...importConflictTrap.containerProps}
                className="desktop-import-conflict-card"
                role="dialog"
                aria-modal="true"
                aria-labelledby={importConflictTitleId}
              >
                <p id={importConflictTitleId} className="desktop-import-conflict-card__title">
                  {importConflict.stage === "existing" ? "检测到已有本地导入项目" : "原项目位于回收站中"}
                </p>
                <p className="desktop-import-conflict-card__body">
                  {importConflict.stage === "existing"
                    ? `所选本地文件组已关联到项目「${importConflict.title}」，要直接打开原项目，还是重新创建新项目？`
                    : `关联的项目「${importConflict.title}」已移入回收站，要从回收站恢复并打开，还是重新创建新项目？`}
                </p>
                <div className="desktop-import-conflict-card__actions">
                  <button
                    type="button"
                    className="desktop-import-conflict-card__btn"
                    disabled={busy}
                    onClick={() => {
                      const paths = importConflict.paths;
                      setImportConflict(null);
                      void createNewCanvasFromLocalPaths(paths).catch((failure: unknown) =>
                        toast.error("导入本地文件失败", { description: backendErrorMessage(failure) }),
                      );
                    }}
                  >
                    新建项目
                  </button>
                  <button
                    type="button"
                    className="desktop-import-conflict-card__btn desktop-import-conflict-card__btn--primary"
                    disabled={busy}
                    onClick={() => {
                      const target = importConflict;
                      setImportConflict(null);
                      if (target.stage === "existing") {
                        void openProjectById(target.canvasId).catch((failure: unknown) =>
                          showFailure(failure, "打开原项目失败"),
                        );
                        return;
                      }
                      void (async () => {
                        try {
                          await canvasProjectClient.change({ kind: "restore", canvasId: target.canvasId });
                          await loadCatalog();
                          setCatalogRevision((current) => current + 1);
                          await openProjectById(target.canvasId);
                          toast.success(`已恢复并打开「${target.title}」`);
                        } catch (failure) {
                          toast.error("无法从回收站恢复", { description: backendErrorMessage(failure) });
                        }
                      })();
                    }}
                  >
                    {importConflict.stage === "existing" ? "打开原项目" : "恢复并打开"}
                  </button>
                </div>
              </section>
            </div>,
            document.body,
          )
        : null}
      {homeSettingsOpen ? (
        <Suspense
          fallback={
            <DeferredDialogFallback
              id="global-settings-dialog"
              label="全局设置"
              onClose={closeHomeSettings}
            />
          }
        >
          <ProviderSettingsDialog
            open
            initialSection={homeSettingsSection}
            onClose={closeHomeSettings}
            onCatalogChanged={() => undefined}
          />
        </Suspense>
      ) : null}
      {threeBoxOpen && <Suspense fallback={<div className="box-loading" role="status">正在打开 3D-BOX…</div>}>
        <ThreeBox onClose={() => {
          setThreeBoxOpen(false);
          requestAnimationFrame(() => document.getElementById(`canvas-tab-${activeCanvasId}`)?.focus());
        }} onStudio={() => {
          void openCreateStudio().catch(failure => toast.error("无法打开创作台", { description: backendErrorMessage(failure) }));
        }} onSendToCanvas={async path => {
          setThreeBoxOpen(false);
          await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          return sendBoxMedia(path);
        }}/>
      </Suspense>}
      {error ? (
        <div className="canvas-session-error">
          <span>
            <ErrorAlert
              error={error.error}
              label={error.label}
              hint={
                canCloseWithRecovery
                  ? "关闭窗口时，本窗口的改动会另存为恢复副本。"
                  : error.retryClose
                    ? "尚未落盘的改动仍在窗口中，可以重试关闭或继续编辑。"
                    : undefined
              }
            />
          </span>
          <button
            type="button"
            disabled={busy || loading || deleteTargets !== null}
            onClick={() => {
              if (retryClosing) {
                void requestWindowClose.current?.().catch((failure: unknown) => {
                  showFailure(failure, "关闭窗口失败", true);
                });
                return;
              }
              runMutation(async () => {
                await flushAll();
                await loadCatalog();
              });
            }}
          >
            {canCloseWithRecovery ? "保存副本并关闭" : retryClosing ? "重试关闭" : "重试"}
          </button>
          <button type="button" onClick={() => setError(null)}>
            {retryClosing ? "继续编辑" : "关闭提示"}
          </button>
        </div>
      ) : null}
      {deleteTargets ? (
        <CanvasDeleteDialog
          canvases={deleteTargets}
          busy={busy}
          trash={isDesktopRuntime()}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => {
            if (mutation.current) return;
            focusActivatedTab.current = true;
            setDeleteTargets(null);
          }}
        />
      ) : null}
    </div>
  );
}
