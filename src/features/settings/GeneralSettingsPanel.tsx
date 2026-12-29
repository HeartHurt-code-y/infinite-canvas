import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ErrorAlert, type ErrorAlertNotice } from "../../components/ErrorAlert";
import {
  formatRawBackendError,
  frontendLog,
  generalSettingsClient,
  isDesktopRuntime,
  type CacheStatus,
  type GeneralSettings,
  type SaveGeneralSettingsPatch,
} from "../../lib/backend";
import { formatByteSize, setAutoDownloadUpdatesEnabled } from "../../lib/appUpdate";
import { toast } from "../../lib/toast";

const MIN_CACHE_LIMIT_MB = 128;
const MAX_CACHE_LIMIT_MB = 102_400;

const DEFAULT_SETTINGS: GeneralSettings = {
  showInTray: true,
  launchAtLogin: false,
  keepAwake: false,
  autoDownloadUpdates: true,
  notifyGeneration: true,
  notifyExport: true,
  notifyDownload: true,
  highPerformanceCanvas: true,
  agentAutoGenerate: false,
  agentCompletionNotification: "inApp",
  computerUseEnabled: true,
  computerAllowLocalFiles: true,
  computerAllowShellCommand: true,
  computerAllowOpenExternal: true,
  computerConfirmBeforeRun: true,
  computerAllowAnyApp: false,
  computerBrowserEnabled: true,
  computerBrowserAllowAllSites: false,
  computerBrowserAllowedSites: [],
  computerBrowserBlockedSites: [],
  computerAuthorizedApps: [],
  cacheLimitMb: 1024,
  cacheDirectory: null,
};

function formatUsedCacheLabel(bytes: number | null): string {
  if (bytes === null) return "读取中…";
  return bytes <= 0 ? "已使用 0 MB" : `已使用 ${formatByteSize(bytes)}`;
}

export function GeneralSettingsPanel() {
  const desktop = isDesktopRuntime();
  const [settings, setSettings] = useState<GeneralSettings>(DEFAULT_SETTINGS);
  const [cacheStatus, setCacheStatus] = useState<CacheStatus | null>(null);
  const [loading, setLoading] = useState(desktop);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [cacheOpen, setCacheOpen] = useState(false);
  const [limitDraft, setLimitDraft] = useState(String(DEFAULT_SETTINGS.cacheLimitMb));
  const [rawError, setRawError] = useState<ErrorAlertNotice | null>(null);

  const reportError = useCallback((error: unknown, label: string) => {
    frontendLog("error", `[settings] ${label}：${formatRawBackendError(error)}`);
    setRawError({ label, error });
  }, []);

  const refreshCacheStatus = useCallback(async () => {
    if (!desktop) return;
    const status = await generalSettingsClient.getCacheStatus();
    setCacheStatus(status);
    setLimitDraft(String(status.limitMb));
  }, [desktop]);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    setLoading(true);
    Promise.all([generalSettingsClient.get(), generalSettingsClient.getCacheStatus()])
      .then(([loaded, status]) => {
        if (!active) return;
        setSettings(loaded);
        setAutoDownloadUpdatesEnabled(loaded.autoDownloadUpdates);
        setCacheStatus(status);
        setLimitDraft(String(loaded.cacheLimitMb));
      })
      .catch((error: unknown) => {
        if (active) reportError(error, "读取通用设置失败");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [desktop, reportError]);

  const applyPatch = useCallback(
    async (
      key: string,
      patch: SaveGeneralSettingsPatch,
      errorLabel: string,
      successText?: string,
      refreshCache = false,
    ) => {
      if (!desktop || busyKey !== null) return;
      setRawError(null);
      setBusyKey(key);
      try {
        const saved = await generalSettingsClient.save(patch);
        setSettings(saved);
        setAutoDownloadUpdatesEnabled(saved.autoDownloadUpdates);
        setLimitDraft(String(saved.cacheLimitMb));
        if (refreshCache) await refreshCacheStatus();
        if (successText) toast.success(successText);
      } catch (error: unknown) {
        reportError(error, errorLabel);
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, desktop, refreshCacheStatus, reportError],
  );

  const handleSaveCacheLimit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = Number(limitDraft.trim());
    if (!Number.isInteger(parsed) || parsed < MIN_CACHE_LIMIT_MB || parsed > MAX_CACHE_LIMIT_MB) {
      setRawError({
        label: "缓存阈值无效",
        error: `请输入 ${MIN_CACHE_LIMIT_MB} 到 ${MAX_CACHE_LIMIT_MB} 之间的整数（MB）。`,
      });
      return;
    }
    void applyPatch(
      "cacheLimitMb",
      { cacheLimitMb: parsed },
      "保存缓存清理阈值失败",
      `缓存清理阈值已设为 ${parsed} MB`,
      true,
    );
  };

  const handlePickCacheDirectory = async () => {
    if (!desktop || busyKey !== null) return;
    setRawError(null);
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: true,
        multiple: false,
        title: "选择缓存目录",
        ...(cacheStatus?.activeDirectory ? { defaultPath: cacheStatus.activeDirectory } : {}),
      });
      if (typeof selected !== "string" || !selected.trim()) return;
      await applyPatch(
        "cacheDirectory",
        { cacheDirectory: selected },
        "更改缓存位置失败",
        "缓存位置已更新，后续新缓存将写入所选目录",
        true,
      );
    } catch (error: unknown) {
      reportError(error, "打开缓存目录选择器失败");
    }
  };

  const handleClearCache = async () => {
    if (!desktop || busyKey !== null) return;
    setRawError(null);
    setBusyKey("clearCache");
    try {
      const status = await generalSettingsClient.clearCache();
      setCacheStatus(status);
      toast.success("已清理项目缓存");
    } catch (error: unknown) {
      reportError(error, "清理缓存失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleOpenLogDirectory = async () => {
    if (!desktop || busyKey !== null) return;
    setRawError(null);
    setBusyKey("openLogDir");
    try {
      await generalSettingsClient.openLogDirectory();
    } catch (error: unknown) {
      reportError(error, "打开日志目录失败");
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportDiagnosticLogs = async () => {
    if (!desktop || busyKey !== null) return;
    setRawError(null);
    setBusyKey("exportLogs");
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const now = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
      const selected = await save({
        title: "导出诊断日志包",
        defaultPath: `infinite-canvas-diagnostics-${stamp}.zip`,
        filters: [{ name: "ZIP 压缩包", extensions: ["zip"] }],
      });
      if (typeof selected !== "string" || !selected.trim()) return;
      const result = await generalSettingsClient.exportDiagnosticLogs(selected);
      toast.success(`已导出诊断包（${result.fileCount} 个文件，${formatByteSize(result.totalBytes)}）`);
    } catch (error: unknown) {
      reportError(error, "导出诊断包失败");
    } finally {
      setBusyKey(null);
    }
  };

  const toggleRows: readonly {
    readonly key: "showInTray" | "launchAtLogin" | "keepAwake" | "autoDownloadUpdates";
    readonly title: string;
    readonly description: string;
  }[] = [
    {
      key: "showInTray",
      title: "在菜单栏中显示",
      description: "关闭主窗口后，仍在系统菜单栏中保留无限画布",
    },
    {
      key: "launchAtLogin",
      title: "开机自启动",
      description: "登录系统后自动启动无限画布",
    },
    {
      key: "keepAwake",
      title: "保持电脑唤醒",
      description:
        "开启后，无限画布运行期间电脑不会自动睡眠，适合离开时跑长任务。屏幕仍会熄灭或锁屏，任务照常运行。",
    },
    {
      key: "autoDownloadUpdates",
      title: "自动下载推荐更新",
      description: "开启后自动下载，安装前需要确认“重启并更新”。",
    },
  ];

  const controlsDisabled = !desktop || loading || busyKey !== null;

  return (
    <div className="settings-dialog__body settings-dialog__body--generic">
      {rawError ? (
        <ErrorAlert
          error={rawError.error}
          label={rawError.label}
          hint="请检查系统权限或路径状态后重试。"
        />
      ) : null}

      <div className="settings-preview-list">
        {toggleRows.map((row) => {
          const checked = settings[row.key];
          return (
            <section className="settings-preview-row" key={row.key}>
              <div className="settings-preview-copy">
                <h2>{row.title}</h2>
                <p>{row.description}</p>
              </div>
              <div className="settings-preview-control">
                <button
                  type="button"
                  role="switch"
                  className="settings-preview-switch"
                  aria-label={row.title}
                  aria-checked={checked}
                  data-checked={checked}
                  disabled={controlsDisabled}
                  onClick={() => {
                    void applyPatch(
                      row.key,
                      { [row.key]: !checked },
                      `更新「${row.title}」失败`,
                    );
                  }}
                />
              </div>
            </section>
          );
        })}

        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>缓存管理</h2>
            <p>清理项目缓存、设置缓存清理阈值或更改缓存位置</p>
          </div>
          <div className="settings-preview-control">
            <button
              type="button"
              className="settings-preview-button"
              aria-expanded={cacheOpen}
              aria-controls="general-cache-panel"
              disabled={!desktop}
              onClick={() => {
                const next = !cacheOpen;
                setCacheOpen(next);
                if (next) {
                  void refreshCacheStatus().catch((error: unknown) => {
                    reportError(error, "刷新缓存占用失败");
                  });
                }
              }}
            >
              <span>{desktop ? formatUsedCacheLabel(cacheStatus?.usedBytes ?? null) : "仅桌面应用"}</span>
              {cacheOpen ? "收起" : "管理"}
            </button>
          </div>
        </section>

        {cacheOpen && desktop ? (
          <div id="general-cache-panel" className="general-cache-panel">
            <div className="general-cache-panel__row">
              <div className="general-cache-panel__copy">
                <strong>缓存占用</strong>
                <span>
                  {cacheStatus
                    ? `预览缓存 ${formatByteSize(cacheStatus.previewCacheBytes)} · 缩略图 ${formatByteSize(cacheStatus.thumbnailCacheBytes)} · 共 ${cacheStatus.fileCount} 个文件`
                    : "读取中…"}
                </span>
              </div>
              <button
                type="button"
                className="settings-preview-button"
                disabled={controlsDisabled || !cacheStatus || cacheStatus.usedBytes === 0}
                onClick={() => {
                  void handleClearCache();
                }}
              >
                {busyKey === "clearCache" ? "清理中…" : "清理缓存"}
              </button>
            </div>

            <form className="general-cache-panel__row" noValidate onSubmit={handleSaveCacheLimit}>
              <div className="general-cache-panel__copy">
                <label htmlFor="general-cache-limit">缓存清理阈值（MB）</label>
                <span>
                  超过阈值后自动按时间清理最旧的预览与缩略图缓存（{MIN_CACHE_LIMIT_MB}–{MAX_CACHE_LIMIT_MB} MB）
                </span>
              </div>
              <div className="general-cache-panel__actions">
                <input
                  id="general-cache-limit"
                  type="number"
                  className="settings-preview-input general-cache-panel__input"
                  min={MIN_CACHE_LIMIT_MB}
                  max={MAX_CACHE_LIMIT_MB}
                  step={64}
                  value={limitDraft}
                  disabled={controlsDisabled}
                  onChange={(event) => setLimitDraft(event.target.value)}
                />
                <button
                  type="submit"
                  className="settings-preview-button"
                  disabled={controlsDisabled}
                >
                  {busyKey === "cacheLimitMb" ? "保存中…" : "保存"}
                </button>
              </div>
            </form>

            <div className="general-cache-panel__row">
              <div className="general-cache-panel__copy">
                <strong>缓存位置</strong>
                <code
                  className="general-cache-panel__path"
                  data-tooltip={cacheStatus?.activeDirectory ?? undefined}
                >
                  {cacheStatus?.activeDirectory ?? "读取中…"}
                </code>
              </div>
              <div className="general-cache-panel__actions">
                <button
                  type="button"
                  className="settings-preview-button"
                  disabled={controlsDisabled}
                  onClick={() => {
                    void handlePickCacheDirectory();
                  }}
                >
                  {busyKey === "cacheDirectory" ? "切换中…" : "更改位置"}
                </button>
                {cacheStatus?.customDirectory ? (
                  <button
                    type="button"
                    className="settings-preview-button"
                    disabled={controlsDisabled}
                    onClick={() => {
                      void applyPatch(
                        "cacheDirectory",
                        { cacheDirectory: null },
                        "恢复默认缓存位置失败",
                        "已恢复默认缓存位置",
                        true,
                      );
                    }}
                  >
                    恢复默认
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>日志与诊断</h2>
            <p>查看本地运行日志，或打包最近日志与崩溃记录以便排查问题</p>
          </div>
          <div className="settings-preview-control general-cache-panel__actions">
            <button
              type="button"
              className="settings-preview-button"
              disabled={controlsDisabled}
              onClick={() => {
                void handleOpenLogDirectory();
              }}
            >
              {busyKey === "openLogDir" ? "打开中…" : "打开日志目录"}
            </button>
            <button
              type="button"
              className="settings-preview-button"
              disabled={controlsDisabled}
              onClick={() => {
                void handleExportDiagnosticLogs();
              }}
            >
              {busyKey === "exportLogs" ? "导出中…" : "导出诊断包"}
            </button>
          </div>
        </section>
      </div>

      {!desktop ? (
        <p className="settings-preview-note">浏览器预览暂不支持修改桌面系统设置，请在桌面应用中操作。</p>
      ) : null}
    </div>
  );
}
