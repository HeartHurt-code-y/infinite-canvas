import { useCallback, useEffect, useState } from "react";
import { ErrorAlert, type ErrorAlertNotice } from "../../components/ErrorAlert";
import { CanvasTestSwitchPanel } from "../workspace/CanvasGpuLayer";
import {
  formatRawBackendError,
  frontendLog,
  generalSettingsClient,
  getHighPerformanceCanvasEnabled,
  isDesktopRuntime,
} from "../../lib/backend";

export function CanvasSettingsPanel() {
  const desktop = isDesktopRuntime();
  const [highPerformanceCanvas, setHighPerformanceCanvas] = useState(getHighPerformanceCanvasEnabled);
  const [loading, setLoading] = useState(desktop);
  const [saving, setSaving] = useState(false);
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
        if (active) setHighPerformanceCanvas(loaded.highPerformanceCanvas);
      })
      .catch((error: unknown) => {
        if (active) reportError(error, "读取画布设置失败");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [desktop, reportError]);

  const handleToggle = async () => {
    if (!desktop || loading || saving) return;
    setRawError(null);
    setSaving(true);
    try {
      const saved = await generalSettingsClient.save({
        highPerformanceCanvas: !highPerformanceCanvas,
      });
      setHighPerformanceCanvas(saved.highPerformanceCanvas);
    } catch (error: unknown) {
      reportError(error, "更新「启用高性能画布引擎」失败");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="settings-dialog__body settings-dialog__body--generic">
      {rawError ? (
        <ErrorAlert
          error={rawError.error}
          label={rawError.label}
          hint="请检查应用状态后重试。"
        />
      ) : null}

      <div className="settings-preview-list">
        <section className="settings-preview-row">
          <div className="settings-preview-copy">
            <h2>启用高性能画布引擎</h2>
            <p>
              高性能引擎可以在大量节点时体验更流畅，但是在少部分机型上存在兼容问题，如果你遇到卡顿或使用异常，可以关闭该选项使用旧版引擎
            </p>
          </div>
          <div className="settings-preview-control">
            <button
              type="button"
              role="switch"
              className="settings-preview-switch"
              aria-label="启用高性能画布引擎"
              aria-checked={highPerformanceCanvas}
              data-checked={highPerformanceCanvas}
              disabled={!desktop || loading || saving}
              onClick={() => {
                void handleToggle();
              }}
            />
          </div>
        </section>
      </div>

      <CanvasTestSwitchPanel inline />

      {!desktop ? (
        <p className="settings-preview-note">浏览器预览暂不支持修改桌面系统设置，请在桌面应用中操作。</p>
      ) : null}
    </div>
  );
}
