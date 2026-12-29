import { useCallback, useEffect, useState } from "react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert, type ErrorAlertNotice } from "../../components/ErrorAlert";
import {
  AGENT_NOTIFICATION_OPTIONS,
  isAgentCompletionNotification,
} from "../../lib/agentNotification";
import {
  formatRawBackendError,
  frontendLog,
  generalSettingsClient,
  getAgentAutoGenerateEnabled,
  getAgentCompletionNotification,
  isDesktopRuntime,
  type AgentCompletionNotification,
  type SaveGeneralSettingsPatch,
} from "../../lib/backend";
import "./AgentSettingsPanel.css";

interface AgentPanelSettings {
  readonly agentAutoGenerate: boolean;
  readonly keepAwake: boolean;
  readonly agentCompletionNotification: AgentCompletionNotification;
}

export function AgentSettingsPanel() {
  const desktop = isDesktopRuntime();
  const [settings, setSettings] = useState<AgentPanelSettings>(() => ({
    agentAutoGenerate: getAgentAutoGenerateEnabled(),
    keepAwake: false,
    agentCompletionNotification: getAgentCompletionNotification(),
  }));
  const [loading, setLoading] = useState(desktop);
  const [busyKey, setBusyKey] = useState<string | null>(null);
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
          agentAutoGenerate: loaded.agentAutoGenerate,
          keepAwake: loaded.keepAwake,
          agentCompletionNotification: loaded.agentCompletionNotification,
        });
      })
      .catch((error: unknown) => {
        if (active) reportError(error, "读取创作Agent设置失败");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [desktop, reportError]);

  const applyPatch = useCallback(
    async (key: string, patch: SaveGeneralSettingsPatch, errorLabel: string) => {
      if (!desktop || busyKey !== null) return;
      setRawError(null);
      setBusyKey(key);
      try {
        const saved = await generalSettingsClient.save(patch);
        setSettings({
          agentAutoGenerate: saved.agentAutoGenerate,
          keepAwake: saved.keepAwake,
          agentCompletionNotification: saved.agentCompletionNotification,
        });
      } catch (error: unknown) {
        reportError(error, errorLabel);
      } finally {
        setBusyKey(null);
      }
    },
    [busyKey, desktop, reportError],
  );

  const controlsDisabled = !desktop || loading || busyKey !== null;

  return (
    <div className="settings-dialog__body settings-dialog__body--generic">
      {rawError ? (
        <ErrorAlert
          error={rawError.error}
          label={rawError.label}
          hint="请检查应用状态或系统权限后重试。"
        />
      ) : null}

      <div className="settings-preview-list">
        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>自动生成图片/视频/音频/剧本</h2>
            <p>开启后无需逐次确认，直接提交生成任务</p>
          </div>
          <div className="settings-preview-control">
            <button
              type="button"
              role="switch"
              className="settings-preview-switch"
              aria-label="自动生成图片/视频/音频/剧本"
              aria-checked={settings.agentAutoGenerate}
              data-checked={settings.agentAutoGenerate}
              disabled={controlsDisabled}
              onClick={() => {
                void applyPatch(
                  "agentAutoGenerate",
                  { agentAutoGenerate: !settings.agentAutoGenerate },
                  "更新「自动生成图片/视频/音频/剧本」失败",
                );
              }}
            />
          </div>
        </section>

        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>保持电脑唤醒</h2>
            <p>
              开启后，无限画布运行期间电脑不会自动睡眠，适合离开时跑长任务。屏幕仍会熄灭或锁屏，任务照常运行。
            </p>
          </div>
          <div className="settings-preview-control">
            <button
              type="button"
              role="switch"
              className="settings-preview-switch"
              aria-label="保持电脑唤醒"
              aria-checked={settings.keepAwake}
              data-checked={settings.keepAwake}
              disabled={controlsDisabled}
              onClick={() => {
                void applyPatch(
                  "keepAwake",
                  { keepAwake: !settings.keepAwake },
                  "更新「保持电脑唤醒」失败",
                );
              }}
            />
          </div>
        </section>

        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>完成通知</h2>
            <p>创作Agent回复完成后，按所选方式提醒</p>
          </div>
          <div className="settings-preview-control">
            <CanvasSelect
              ariaLabel="完成通知"
              className="settings-select"
              menuClassName="settings-select-menu"
              menuAlign="end"
              menuWidth={156}
              value={settings.agentCompletionNotification}
              options={AGENT_NOTIFICATION_OPTIONS}
              disabled={controlsDisabled}
              onChange={(value) => {
                if (isAgentCompletionNotification(value)) {
                  void applyPatch(
                    "agentCompletionNotification",
                    { agentCompletionNotification: value },
                    "更新「完成通知」失败",
                  );
                }
              }}
            />
          </div>
        </section>
      </div>

      {!desktop ? (
        <p className="settings-preview-note">浏览器预览暂不支持修改桌面系统设置，请在桌面应用中操作。</p>
      ) : null}
    </div>
  );
}
