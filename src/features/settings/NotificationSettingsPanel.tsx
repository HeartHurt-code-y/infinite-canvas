import { useCallback, useEffect, useState } from "react";
import { ErrorAlert, type ErrorAlertNotice } from "../../components/ErrorAlert";
import {
  formatRawBackendError,
  frontendLog,
  generalSettingsClient,
  isDesktopRuntime,
  type GeneralSettings,
  type SaveGeneralSettingsPatch,
} from "../../lib/backend";

type NotificationToggleKey = "notifyGeneration" | "notifyExport" | "notifyDownload";

const DEFAULT_NOTIFICATION_SETTINGS: Pick<GeneralSettings, NotificationToggleKey> = {
  notifyGeneration: true,
  notifyExport: true,
  notifyDownload: true,
};

const NOTIFICATION_OPTIONS: readonly {
  readonly key: NotificationToggleKey;
  readonly label: string;
  readonly description: string;
}[] = [
  {
    key: "notifyGeneration",
    label: "生成",
    description: "生成任务完成、失败、自动重试或自动查询停止时提醒",
  },
  {
    key: "notifyExport",
    label: "导出",
    description: "导出媒体、GIF、文本、压缩包或按名称交付完成时提醒",
  },
  {
    key: "notifyDownload",
    label: "下载",
    description: "下载资产、产物文件、视频或应用更新完成时提醒",
  },
];

function summarizeNotificationTypes(settings: Pick<GeneralSettings, NotificationToggleKey>): string {
  const active = NOTIFICATION_OPTIONS.filter((option) => settings[option.key]).map(
    (option) => option.label,
  );
  return active.length > 0 ? active.join(" & ") : "已关闭";
}

export function NotificationSettingsPanel() {
  const desktop = isDesktopRuntime();
  const [settings, setSettings] = useState(DEFAULT_NOTIFICATION_SETTINGS);
  const [loading, setLoading] = useState(desktop);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [typesOpen, setTypesOpen] = useState(false);
  const [rawError, setRawError] = useState<ErrorAlertNotice | null>(null);

  const reportError = useCallback((error: unknown, label: string) => {
    frontendLog("error", `[settings] ${label}：${formatRawBackendError(error)}`);
    setRawError({ label, error });
  }, []);

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    setLoading(true);
    generalSettingsClient
      .get()
      .then((loaded) => {
        if (!active) return;
        setSettings({
          notifyGeneration: loaded.notifyGeneration,
          notifyExport: loaded.notifyExport,
          notifyDownload: loaded.notifyDownload,
        });
      })
      .catch((error: unknown) => {
        if (active) reportError(error, "读取通知设置失败");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [desktop, reportError]);

  const applyToggle = useCallback(
    async (key: NotificationToggleKey, checked: boolean, label: string) => {
      if (!desktop || busyKey !== null) return;
      setRawError(null);
      setBusyKey(key);
      const patch: SaveGeneralSettingsPatch = { [key]: checked };
      try {
        const saved = await generalSettingsClient.save(patch);
        setSettings({
          notifyGeneration: saved.notifyGeneration,
          notifyExport: saved.notifyExport,
          notifyDownload: saved.notifyDownload,
        });
      } catch (error: unknown) {
        reportError(error, `更新「${label}」通知失败`);
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, desktop, reportError],
  );

  const handleOpenSystemSettings = async () => {
    if (!desktop || busyKey !== null) return;
    setRawError(null);
    setBusyKey("systemSettings");
    try {
      await generalSettingsClient.openSystemNotificationSettings();
    } catch (error: unknown) {
      reportError(error, "打开系统通知设置失败");
    } finally {
      setBusyKey(null);
    }
  };

  const controlsDisabled = !desktop || loading || busyKey !== null;

  return (
    <div className="settings-dialog__body settings-dialog__body--generic">
      {rawError ? (
        <ErrorAlert
          error={rawError.error}
          label={rawError.label}
          hint="请检查系统权限或应用状态后重试。"
        />
      ) : null}

      <div className="settings-preview-list">
        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>通知任务类型</h2>
            <p>选择需要接收通知的任务类型</p>
          </div>
          <div className="settings-preview-control">
            <button
              type="button"
              className="settings-preview-button"
              aria-expanded={typesOpen}
              aria-controls="notification-task-types-panel"
              disabled={!desktop}
              onClick={() => setTypesOpen((open) => !open)}
            >
              {summarizeNotificationTypes(settings)}
            </button>
          </div>
        </section>

        {typesOpen && desktop ? (
          <div id="notification-task-types-panel" className="general-cache-panel">
            {NOTIFICATION_OPTIONS.map((option) => {
              const checked = settings[option.key];
              return (
                <div className="general-cache-panel__row" key={option.key}>
                  <div className="general-cache-panel__copy">
                    <strong>{option.label}</strong>
                    <span>{option.description}</span>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    className="settings-preview-switch"
                    aria-label={`接收${option.label}通知`}
                    aria-checked={checked}
                    data-checked={checked}
                    disabled={controlsDisabled}
                    onClick={() => {
                      void applyToggle(option.key, !checked, option.label);
                    }}
                  />
                </div>
              );
            })}
          </div>
        ) : null}

        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>系统通知权限设置</h2>
            <p>前往系统设置，管理本应用的通知权限</p>
          </div>
          <div className="settings-preview-control">
            <button
              type="button"
              className="settings-preview-button"
              disabled={!desktop || busyKey === "systemSettings"}
              onClick={() => {
                void handleOpenSystemSettings();
              }}
            >
              {busyKey === "systemSettings" ? "正在打开…" : "打开系统通知设置"}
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
