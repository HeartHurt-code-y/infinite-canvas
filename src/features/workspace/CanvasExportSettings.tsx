import { memo, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage, isDesktopRuntime } from "../../lib/backend";
import {
  hasSeenExportSettingsGuide,
  markExportSettingsGuideSeen,
  readProjectExportSettings,
  registerExportConflictResolver,
  runProjectAutoExport,
  setActiveExportCanvasId,
  writeProjectExportSettings,
  type AutoExportItem,
  type AutoExportStatus,
  type ExportConflictAction,
  type ExportConflictRequest,
} from "../../lib/projectExportSettings";
import { toast } from "../../lib/toast";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import "./CanvasExportSettings.css";

export interface CanvasExportSettingsProps {
  readonly canvasId: string;
  readonly active: boolean;
  readonly getAutoExportItems?: (() => readonly AutoExportItem[]) | undefined;
  readonly autoExportRevision?: number | undefined;
}

function FolderIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.66667 3.33333C2.29848 3.33333 2 3.63181 2 4V12C2 12.3682 2.29848 12.6667 2.66667 12.6667H13.3333C13.7015 12.6667 14 12.3682 14 12V5.66667C14 5.29848 13.7015 5 13.3333 5H7.76393C7.48466 5 7.22112 4.86908 7.05279 4.64622L6.44721 3.84489C6.27888 3.62203 6.01534 3.49111 5.73607 3.49111H2.66667V3.33333ZM1 4C1 3.07953 1.74619 2.33333 2.66667 2.33333H5.73607C6.32952 2.33333 6.88953 2.61153 7.24721 3.08511L7.85279 3.88644C7.86858 3.90734 7.89328 3.91962 7.91947 3.91962H13.3333C14.2538 3.91962 15 4.66581 15 5.58629V12C15 12.9205 14.2538 13.6667 13.3333 13.6667H2.66667C1.74619 13.6667 1 12.9205 1 12V4Z"
        fill="currentColor"
      />
    </svg>
  );
}

function SwapIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M11.6464 3.14645C11.8417 2.95118 12.1583 2.95118 12.3536 3.14645L14.3536 5.14645C14.5488 5.34171 14.5488 5.65829 14.3536 5.85355L12.3536 7.85355C12.1583 8.04882 11.8417 8.04882 11.6464 7.85355C11.4512 7.65829 11.4512 7.34171 11.6464 7.14645L12.7929 6H3.5C3.22386 6 3 5.77614 3 5.5C3 5.22386 3.22386 5 3.5 5H12.7929L11.6464 3.85355C11.4512 3.65829 11.4512 3.34171 11.6464 3.14645ZM4.35355 8.14645C4.54882 8.34171 4.54882 8.65829 4.35355 8.85355L3.20711 10H12.5C12.7761 10 13 10.2239 13 10.5C13 10.7761 12.7761 11 12.5 11H3.20711L4.35355 12.1464C4.54882 12.3417 4.54882 12.6583 4.35355 12.8536C4.15829 13.0488 3.84171 13.0488 3.64645 12.8536L1.64645 10.8536C1.45118 10.6583 1.45118 10.3417 1.64645 10.1464L3.64645 8.14645C3.84171 7.95118 4.15829 7.95118 4.35355 8.14645Z"
        fill="currentColor"
      />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M11.4798 3.81315C11.6751 3.61789 11.9916 3.61789 12.1868 3.81315C12.3821 4.00841 12.3821 4.32492 12.1868 4.52018L8.70703 8L12.1868 11.4798C12.3821 11.6751 12.3821 11.9916 12.1868 12.1868C11.9916 12.3821 11.6751 12.3821 11.4798 12.1868L8 8.70703L4.52018 12.1868C4.32492 12.3821 4.00841 12.3821 3.81315 12.1868C3.61789 11.9916 3.61789 11.6751 3.81315 11.4798L7.29297 8L3.81315 4.52018C3.61789 4.32492 3.61789 4.00841 3.81315 3.81315C4.00841 3.61789 4.32492 3.61789 4.52018 3.81315L8 7.29297L11.4798 3.81315Z"
        fill="currentColor"
      />
    </svg>
  );
}

export const CanvasExportSettings = memo(function CanvasExportSettings({
  canvasId,
  active,
  getAutoExportItems,
  autoExportRevision = 0,
}: CanvasExportSettingsProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [autoExportAll, setAutoExportAll] = useState(false);
  const [directory, setDirectory] = useState<string | null>(null);
  const [pickingDir, setPickingDir] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [autoExportStatus, setAutoExportStatus] = useState<AutoExportStatus>({
    state: "idle",
    exportedCount: 0,
  });
  const autoExportRunningRef = useRef(false);
  const [conflict, setConflict] = useState<{
    readonly request: ExportConflictRequest;
    readonly resolve: (action: ExportConflictAction) => void;
  } | null>(null);

  const triggerAutoExport = useCallback(async () => {
    if (!active || !isDesktopRuntime() || !getAutoExportItems || autoExportRunningRef.current) {
      return;
    }
    const current = readProjectExportSettings(canvasId);
    if (!current.enabled || !current.autoExportAll || !current.directory) {
      setAutoExportStatus({ state: "idle", exportedCount: 0 });
      return;
    }
    autoExportRunningRef.current = true;
    try {
      await runProjectAutoExport(canvasId, getAutoExportItems(), setAutoExportStatus);
    } finally {
      autoExportRunningRef.current = false;
    }
  }, [active, canvasId, getAutoExportItems]);

  useEffect(() => {
    if (!active || !isDesktopRuntime() || !getAutoExportItems) return;
    const current = readProjectExportSettings(canvasId);
    if (!current.enabled || !current.autoExportAll) return;
    const timer = window.setTimeout(() => {
      void triggerAutoExport();
    }, 900);
    return () => window.clearTimeout(timer);
  }, [active, autoExportRevision, canvasId, getAutoExportItems, triggerAutoExport]);

  useEffect(() => {
    if (!active) return;
    setActiveExportCanvasId(canvasId);
    const unregister = registerExportConflictResolver(
      (request) =>
        new Promise<ExportConflictAction>((resolve) => {
          setConflict({ request, resolve });
        }),
    );
    return () => {
      unregister();
    };
  }, [active, canvasId]);

  useEffect(() => {
    if (!active || !isDesktopRuntime()) return;
    if (!hasSeenExportSettingsGuide()) {
      markExportSettingsGuideSeen();
      setGuideOpen(true);
    }
  }, [active]);

  const guideLayer = useFloatingLayerAnchor<HTMLDivElement>({
    open: guideOpen,
    anchorRef: triggerRef,
    align: "end",
    preferAbove: false,
    minWidth: 232,
    maxWidth: 264,
    maxHeight: 160,
    gap: 8,
  });

  useDismissOnOutside(
    guideOpen,
    guideLayer.ref,
    triggerRef,
    () => setGuideOpen(false),
    guideLayer.layerId,
  );
  useEscapeHandler(
    {
      canHandle: () => guideOpen,
      handle: () => setGuideOpen(false),
    },
    guideOpen,
  );

  const openModal = useCallback(() => {
    setGuideOpen(false);
    const current = readProjectExportSettings(canvasId);
    setEnabled(current.enabled);
    setAutoExportAll(current.autoExportAll);
    setDirectory(current.directory);
    setErrorMessage("");
    setDialogOpen(true);
  }, [canvasId]);

  const closeModal = useCallback(() => {
    setDialogOpen(false);
    setErrorMessage("");
  }, []);

  const modalTrap = useModalFocusTrap({
    active: dialogOpen,
    onEscape: closeModal,
    returnFocusRef: triggerRef,
  });

  const settleConflict = useCallback(
    (action: ExportConflictAction) => {
      setConflict((current) => {
        current?.resolve(action);
        return null;
      });
    },
    [],
  );

  const conflictTrap = useModalFocusTrap({
    active: conflict !== null,
    onEscape: () => settleConflict("cancel"),
  });

  const pickDirectory = useCallback(async () => {
    if (!isDesktopRuntime()) {
      toast.info("设置本地导出目录需在桌面端运行");
      return;
    }
    setPickingDir(true);
    setErrorMessage("");
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const chosen = await open({
        directory: true,
        multiple: false,
        title: "选择项目默认导出目录",
        ...(directory ? { defaultPath: directory } : {}),
      });
      if (typeof chosen === "string" && chosen.trim()) {
        setDirectory(chosen.trim());
      }
    } catch (failure) {
      setErrorMessage(backendErrorMessage(failure));
    } finally {
      setPickingDir(false);
    }
  }, [directory]);

  const handleSave = useCallback(() => {
    if (enabled && !directory) {
      setErrorMessage("请先选择一个项目默认导出目录");
      return;
    }
    try {
      writeProjectExportSettings(canvasId, {
        enabled,
        directory,
        autoExportAll: enabled && autoExportAll,
      });
      setDialogOpen(false);
      if (enabled && autoExportAll) {
        toast.success("已开启自动导出全部素材（AutoSave）");
        void triggerAutoExport();
      } else {
        setAutoExportStatus({ state: "idle", exportedCount: 0 });
        toast.success(enabled ? "已保存项目默认导出目录" : "已关闭项目默认导出目录");
      }
    } catch (failure) {
      setErrorMessage(backendErrorMessage(failure));
    }
  }, [autoExportAll, canvasId, directory, enabled, triggerAutoExport]);

  const runningAutoExport = autoExportStatus.state === "running";
  const pausedAutoExport = autoExportStatus.state === "paused";
  const triggerTitle = runningAutoExport
    ? autoExportStatus.total > 0
      ? `自动导出中（${autoExportStatus.completed}/${autoExportStatus.total}）`
      : "自动导出中"
    : pausedAutoExport
      ? autoExportStatus.message
      : undefined;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`canvas-export-settings__trigger${runningAutoExport ? " is-running" : ""}${pausedAutoExport ? " is-paused" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={dialogOpen}
        title={triggerTitle}
        onClick={openModal}
      >
        {runningAutoExport ? (
          <>
            <span className="canvas-export-settings__spinner" aria-hidden="true" />
            <span>
              {autoExportStatus.total > 0
                ? `自动导出中 (${autoExportStatus.completed}/${autoExportStatus.total})`
                : "自动导出中"}
            </span>
          </>
        ) : pausedAutoExport ? (
          "自动导出已暂停"
        ) : (
          "导出设置"
        )}
      </button>
      {guideOpen
        ? createPortal(
            <div
              ref={guideLayer.ref}
              className="canvas-export-settings__guide"
              role="dialog"
              aria-label="导出设置引导"
            >
              <span className="canvas-export-settings__guide-arrow" aria-hidden="true" />
              <p>随时设置或修改本项目默认导出目录</p>
              <div className="canvas-export-settings__guide-actions">
                <button type="button" onClick={() => setGuideOpen(false)}>
                  知道了
                </button>
              </div>
            </div>,
            document.body,
          )
        : null}
      {dialogOpen
        ? createPortal(
            <div
              className="canvas-export-settings__backdrop"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) closeModal();
              }}
            >
              <div
                ref={modalTrap.ref}
                {...modalTrap.containerProps}
                role="dialog"
                aria-modal="true"
                aria-labelledby="canvas-export-settings-title"
                className="canvas-export-settings__modal"
              >
                <div className="canvas-export-settings__header">
                  <h2 id="canvas-export-settings-title">项目导出设置</h2>
                  <button
                    type="button"
                    className="canvas-export-settings__close"
                    aria-label="关闭"
                    onClick={closeModal}
                  >
                    <CloseIcon />
                  </button>
                </div>
                <div className="canvas-export-settings__body">
                  <div className="canvas-export-settings__toggle-row">
                    <span>使用项目默认导出位置</span>
                    <button
                      type="button"
                      role="switch"
                      aria-label="使用项目默认导出位置"
                      aria-checked={enabled}
                      disabled={pickingDir}
                      className={`canvas-export-settings__switch${enabled ? " is-checked" : ""}`}
                      onClick={() => {
                        setErrorMessage("");
                        const next = !enabled;
                        setEnabled(next);
                        if (!next) setAutoExportAll(false);
                        if (next && !directory && isDesktopRuntime()) {
                          void pickDirectory();
                        }
                      }}
                    >
                      <span className="canvas-export-settings__switch-thumb" />
                    </button>
                  </div>
                  <div className="canvas-export-settings__toggle-row">
                    <div>
                      <span>自动导出全部素材</span>
                      <p className="canvas-export-settings__subhint">
                        在导出目录的 AutoSave 下按账本增量自动保存文本（.txt）、脚本（.csv）与本地产物
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-label="自动导出全部素材"
                      aria-checked={enabled && autoExportAll}
                      disabled={pickingDir || !enabled}
                      className={`canvas-export-settings__switch${enabled && autoExportAll ? " is-checked" : ""}`}
                      onClick={() => {
                        setErrorMessage("");
                        setAutoExportAll((current) => !current);
                      }}
                    >
                      <span className="canvas-export-settings__switch-thumb" />
                    </button>
                  </div>
                  {pausedAutoExport ? (
                    <div className="canvas-export-settings__paused-banner" role="alert">
                      <span>{autoExportStatus.message}</span>
                      <button
                        type="button"
                        onClick={() => {
                          void triggerAutoExport();
                        }}
                      >
                        立即重试
                      </button>
                    </div>
                  ) : null}
                  <div className="canvas-export-settings__dir-box">
                    <div className="canvas-export-settings__dir-info">
                      <span className="canvas-export-settings__dir-icon" aria-hidden="true">
                        <FolderIcon />
                      </span>
                      <span
                        className="canvas-export-settings__dir-path"
                        title={directory ?? undefined}
                      >
                        {directory ?? "尚未设置导出目录"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="canvas-export-settings__dir-change"
                      aria-label="更改导出目录"
                      aria-busy={pickingDir}
                      data-tooltip="更改导出目录"
                      disabled={pickingDir}
                      onClick={() => {
                        void pickDirectory();
                      }}
                    >
                      <SwapIcon />
                    </button>
                  </div>
                  <div className="canvas-export-settings__hint">
                    <p>
                      {enabled
                        ? "后续在当前项目中导出的内容将默认保存至该位置。"
                        : "关闭状态下，每次导出时选择保存位置。"}
                    </p>
                    <p>
                      {enabled
                        ? "更改后只影响后续新导出的内容，历史导出的内容保存位置不变。"
                        : "保存后生效，已导出的文件不会移动。"}
                    </p>
                  </div>
                  {errorMessage ? (
                    <p className="canvas-export-settings__error" role="alert">
                      {errorMessage}
                    </p>
                  ) : null}
                  <div className="canvas-export-settings__footer">
                    <button
                      type="button"
                      className="canvas-export-settings__btn-secondary"
                      disabled={pickingDir}
                      onClick={closeModal}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="canvas-export-settings__btn-primary"
                      disabled={pickingDir}
                      onClick={handleSave}
                    >
                      保存设置
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
      {conflict
        ? createPortal(
            <div
              className="canvas-export-settings__backdrop"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget) settleConflict("cancel");
              }}
            >
              <div
                ref={conflictTrap.ref}
                {...conflictTrap.containerProps}
                role="dialog"
                aria-modal="true"
                aria-labelledby="canvas-export-conflict-title"
                className="canvas-export-settings__modal"
              >
                <div className="canvas-export-settings__header">
                  <h2 id="canvas-export-conflict-title">导出文件已存在</h2>
                  <button
                    type="button"
                    className="canvas-export-settings__close"
                    aria-label="关闭"
                    onClick={() => settleConflict("cancel")}
                  >
                    <CloseIcon />
                  </button>
                </div>
                <div className="canvas-export-settings__body">
                  <div className="canvas-export-settings__hint">
                    <p>
                      默认导出目录中已存在同名文件「{conflict.request.fileName}」，请选择处理方式。
                    </p>
                  </div>
                  <div className="canvas-export-settings__footer">
                    <button
                      type="button"
                      className="canvas-export-settings__btn-secondary"
                      onClick={() => settleConflict("cancel")}
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      className="canvas-export-settings__btn-secondary"
                      onClick={() => settleConflict("keep-both")}
                    >
                      保留两者
                    </button>
                    <button
                      type="button"
                      className="canvas-export-settings__btn-primary"
                      onClick={() => settleConflict("replace")}
                    >
                      替换
                    </button>
                  </div>
                </div>
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
});
