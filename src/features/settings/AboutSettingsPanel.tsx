import { useEffect } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { isDesktopRuntime } from "../../lib/backend";
import { usePartnerBuild } from "../../lib/canvasLicense";
import {
  checkForAppUpdate,
  dismissAvailableAppUpdate,
  downloadPercent,
  formatByteSize,
  formatDownloadProgress,
  installAvailableAppUpdate,
  loadCurrentAppVersion,
  relaunchAfterAppUpdate,
  useAppUpdate,
  type AppUpdateState,
} from "../../lib/appUpdate";

export function AboutSettingsPanel() {
  const desktop = isDesktopRuntime();
  const partnerBuild = usePartnerBuild();
  const snapshot = useAppUpdate();

  useEffect(() => {
    if (!desktop) return;
    void loadCurrentAppVersion();
  }, [desktop]);

  const showProgress = snapshot.status === "preparing" || snapshot.status === "downloading";
  const showNotes =
    Boolean(snapshot.notes) &&
    (snapshot.status === "available" ||
      showProgress ||
      snapshot.status === "ready" ||
      snapshot.status === "restarting" ||
      (snapshot.status === "error" && Boolean(snapshot.availableVersion)));
  const showDetailPanel = !partnerBuild && (showProgress || showNotes);

  return (
    <div className="settings-dialog__body settings-dialog__body--generic">
      {!partnerBuild && snapshot.error ? (
        <ErrorAlert
          error={snapshot.error}
          hint="更新检查失败，可点下方按钮重试；若是网络问题，请检查代理或防火墙设置。"
        />
      ) : null}

      <div className="settings-preview-list">
        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>版本信息</h2>
            <p>{versionDescription(snapshot, desktop, partnerBuild)}</p>
          </div>
          {partnerBuild ? null : (
            <div className="settings-preview-control general-cache-panel__actions">
              {renderUpdateControls(snapshot, desktop)}
            </div>
          )}
        </section>

        {showDetailPanel ? (
          <div className="general-cache-panel">
            {showProgress ? (
              <div className="app-update-settings__progress">
                <progress
                  max={100}
                  value={
                    snapshot.status === "preparing"
                      ? downloadPercent(snapshot.preparedBytes, snapshot.totalPreparationBytes)
                      : downloadPercent(snapshot.downloadedBytes, snapshot.totalBytes)
                  }
                  aria-label={snapshot.status === "preparing" ? "本地运行组件准备进度" : "更新下载进度"}
                />
                <span>
                  {snapshot.status === "preparing"
                    ? snapshot.totalPreparationBytes > 0
                      ? `${formatDownloadProgress(snapshot.preparedBytes, snapshot.totalPreparationBytes)} · 复用 ${formatByteSize(snapshot.reusedResourceBytes)} · 下载 ${formatByteSize(snapshot.downloadedResourceBytes)}`
                      : "正在准备本地运行组件…"
                    : formatDownloadProgress(snapshot.downloadedBytes, snapshot.totalBytes)}
                </span>
              </div>
            ) : null}
            {showNotes ? <p className="app-update-settings__notes">{snapshot.notes}</p> : null}
          </div>
        ) : null}
      </div>

      {partnerBuild ? (
        <p className="settings-preview-note">合作版安装包由合作方提供。</p>
      ) : !desktop ? (
        <p className="settings-preview-note">
          浏览器预览不能检查更新或升级安装包，请在已安装的桌面应用中操作。
        </p>
      ) : null}
    </div>
  );
}

function versionDescription(
  snapshot: AppUpdateState,
  desktop: boolean,
  partnerBuild: boolean,
): string {
  if (!desktop) return "无限画布当前已安装版本 · 仅安装版显示";
  const base = snapshot.currentVersion
    ? `无限画布当前已安装版本 ${snapshot.currentVersion}`
    : "无限画布当前已安装版本 · 读取中…";
  if (partnerBuild) return base;
  if (snapshot.status === "checking") return `${base} · 正在检查更新…`;
  if (snapshot.status === "current") return `${base} · 已是最新版本`;
  if (snapshot.status === "preparing") return `${base} · 正在准备本地运行组件…`;
  if (snapshot.status === "downloading") {
    return `${base} · 正在下载${snapshot.availableVersion ? ` ${snapshot.availableVersion}` : "更新"}`;
  }
  if (snapshot.status === "ready") {
    return `${base} · ${snapshot.availableVersion ? `新版本 ${snapshot.availableVersion} 已就绪` : "更新已就绪"}`;
  }
  if (snapshot.status === "restarting") return `${base} · 正在安装并重启…`;
  if (
    snapshot.availableVersion &&
    (snapshot.status === "available" || snapshot.status === "error")
  ) {
    return `${base} · 发现新版本 ${snapshot.availableVersion}`;
  }
  return base;
}

function renderUpdateControls(snapshot: AppUpdateState, desktop: boolean) {
  if (!desktop) {
    return (
      <button type="button" className="settings-preview-button" disabled>
        检查更新
      </button>
    );
  }
  if (snapshot.status === "preparing" || snapshot.status === "downloading") {
    return (
      <button type="button" className="settings-preview-button" disabled>
        {snapshot.status === "preparing" ? "正在准备…" : "正在下载…"}
      </button>
    );
  }
  if (snapshot.status === "ready" || snapshot.status === "restarting") {
    return (
      <button
        type="button"
        className="settings-preview-button"
        disabled={snapshot.status === "restarting"}
        onClick={() => {
          void relaunchAfterAppUpdate();
        }}
      >
        {snapshot.status === "restarting"
          ? "正在安装…"
          : snapshot.recoveryAction === "restart-only"
            ? "仅重启应用"
            : snapshot.recoveryAction === "retry-install"
              ? "重试安装并重启"
              : "重启并更新"}
      </button>
    );
  }
  if (snapshot.status === "error" && snapshot.recoveryAction === "restart-to-recheck") {
    return (
      <button
        type="button"
        className="settings-preview-button"
        onClick={() => {
          void relaunchAfterAppUpdate();
        }}
      >
        重启应用后检查
      </button>
    );
  }
  if (
    snapshot.status === "available" ||
    (snapshot.status === "error" && snapshot.availableVersion)
  ) {
    return (
      <>
        <button
          type="button"
          className="settings-preview-button"
          onClick={() => {
            void installAvailableAppUpdate();
          }}
        >
          {snapshot.status === "error" ? "重试更新" : "立即更新"}
        </button>
        <button
          type="button"
          className="settings-preview-button"
          onClick={dismissAvailableAppUpdate}
        >
          稍后
        </button>
      </>
    );
  }
  return (
    <button
      type="button"
      className="settings-preview-button"
      disabled={snapshot.status === "checking"}
      onClick={() => {
        void checkForAppUpdate();
      }}
    >
      {snapshot.status === "checking" ? "正在检查…" : "检查更新"}
    </button>
  );
}
