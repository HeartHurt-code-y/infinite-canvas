import { useCallback, useEffect, useRef, useState } from "react";

import { ErrorAlert, type ErrorAlertNotice } from "../../components/ErrorAlert";
import {
  formatRawBackendError,
  frontendLog,
  generalSettingsClient,
  isDesktopRuntime,
} from "../../lib/backend";
import { toast } from "../../lib/toast";
import {
  COMPUTER_USE_SELECTOR,
  DESKTOP_PLUGIN_CATALOG,
  DESKTOP_PLUGIN_DISPLAY_ORDER,
  DESKTOP_PLUGIN_SUMMARIES,
  isDesktopPluginEnabled,
  readConfiguredComfyUiBaseUrl,
  readDesktopPluginPreferences,
  writeComfyUiBaseUrl,
  writeDesktopPluginPreference,
  type DesktopPluginDetection,
  type DesktopPluginPreferenceMap,
} from "../home/DesktopHomePluginCatalog";
import { DesktopPluginIcon } from "../home/DesktopHomePluginIcons";
import { detectDesktopPlugins } from "../workspace/desktopAgentEngine";
import "./PluginExtensionsSettings.css";

const PLUGINS = DESKTOP_PLUGIN_DISPLAY_ORDER.flatMap((selector) => {
  const plugin = DESKTOP_PLUGIN_CATALOG.find((item) => item.selector === selector);
  return plugin ? [plugin] : [];
});

export function PluginExtensionsSettings() {
  const desktop = isDesktopRuntime();
  const [prefs, setPrefs] = useState<DesktopPluginPreferenceMap>(readDesktopPluginPreferences);
  const [detections, setDetections] = useState<Readonly<Record<string, DesktopPluginDetection>>>({});
  const [detecting, setDetecting] = useState(desktop);
  const [loadError, setLoadError] = useState<ErrorAlertNotice | null>(null);
  const [comfyUrlDraft, setComfyUrlDraft] = useState(() => readConfiguredComfyUiBaseUrl() ?? "");
  const [comfyError, setComfyError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const refreshDetections = useCallback(
    async (comfyuiUrl?: string): Promise<Readonly<Record<string, DesktopPluginDetection>> | null> => {
      if (!desktop) return null;
      const requestId = ++requestRef.current;
      setDetecting(true);
      setLoadError(null);
      try {
        const list = await detectDesktopPlugins(comfyuiUrl);
        if (requestRef.current !== requestId) return null;
        const next: Record<string, DesktopPluginDetection> = {};
        for (const item of list) next[item.selector] = item;
        setDetections(next);
        return next;
      } catch (error: unknown) {
        if (requestRef.current !== requestId) return null;
        frontendLog("error", `[plugin-settings] 检测本机 Agent 应用失败：${formatRawBackendError(error)}`);
        setLoadError({ label: "检测本机 Agent 应用失败", error });
        return null;
      } finally {
        if (requestRef.current === requestId) setDetecting(false);
      }
    },
    [desktop],
  );

  useEffect(() => {
    if (!desktop) return;
    void refreshDetections();
    return () => {
      requestRef.current += 1;
    };
  }, [desktop, refreshDetections]);

  const setPluginEnabled = (selector: string, label: string) => {
    const nextEnabled = !isDesktopPluginEnabled(selector, prefs);
    setPrefs(writeDesktopPluginPreference(selector, nextEnabled));
    toast.success(nextEnabled ? `已添加「${label}」` : `已停用「${label}」`);
    if (desktop && selector === COMPUTER_USE_SELECTOR) {
      void generalSettingsClient
        .save({ computerUseEnabled: nextEnabled })
        .then(() => refreshDetections())
        .catch((error: unknown) => {
          frontendLog("error", `[plugin-settings] 同步操作电脑开关失败：${formatRawBackendError(error)}`);
          setLoadError({ label: "同步操作电脑开关失败", error });
        });
    }
  };

  const saveComfyUrl = async (raw: string) => {
    const trimmed = raw.trim();
    let saved: string | null = null;
    try {
      if (trimmed) {
        saved = writeComfyUiBaseUrl(trimmed);
        setComfyUrlDraft(saved);
      } else {
        writeComfyUiBaseUrl("");
        setComfyUrlDraft("");
      }
    } catch (reason: unknown) {
      setComfyError(reason instanceof Error ? reason.message : "请输入合法的 ComfyUI 服务地址");
      return;
    }
    setComfyError(null);
    if (!desktop) {
      toast.success(trimmed ? "已保存 ComfyUI 地址" : "已恢复自动探测");
      return;
    }
    const next = await refreshDetections(saved ?? "");
    if (!next) return;
    const comfy = next["comfyui@public"];
    if (comfy?.available) {
      toast.success("ComfyUI 已连接", { description: comfy.detail });
    } else {
      toast.info(trimmed ? "已保存 ComfyUI 地址" : "已恢复自动探测", {
        description: comfy?.detail ?? "未检测到运行中的 ComfyUI 服务",
      });
    }
  };

  const enabledCount = PLUGINS.filter((plugin) => isDesktopPluginEnabled(plugin.selector, prefs)).length;

  return (
    <div className="settings-dialog__body settings-dialog__body--generic">
      <div className="plugin-settings">
        {loadError ? (
          <ErrorAlert
            error={loadError.error}
            label={loadError.label}
            hint="请确认桌面应用正在运行，然后重试。"
          />
        ) : null}

        <div className="plugin-settings__head">
          <div className="plugin-settings__head-copy">
            <h2>Agent 应用</h2>
            <p>查看本机 Agent 应用的检测状态，并选择是否在创作时启用。已启用 {enabledCount} 个。</p>
          </div>
          <button
            type="button"
            className="plugin-settings__button"
            disabled={!desktop || detecting}
            onClick={() => void refreshDetections()}
          >
            {detecting ? "检测中…" : "重新检测"}
          </button>
        </div>

        {!desktop ? (
          <p className="plugin-settings__note">仅桌面应用可读取本机 Agent 应用状态与服务地址。</p>
        ) : null}

        <div className="plugin-settings__list">
          {PLUGINS.map((plugin) => {
            const enabled = isDesktopPluginEnabled(plugin.selector, prefs);
            const detected = detections[plugin.selector];
            const available = detected?.available;
            const state = available === undefined
              ? detecting ? "检测中…" : desktop ? "未检测" : "仅桌面端"
              : available ? "已检测到" : "未检测到";
            return (
              <div className="plugin-settings__row" key={plugin.selector} data-enabled={enabled}>
                <DesktopPluginIcon
                  brandIcon={plugin.brandIcon}
                  size={34}
                  monogram={plugin.monogram}
                  tileColor={plugin.tileColor}
                  tileTextColor={plugin.tileTextColor}
                  className="plugin-settings__icon"
                />
                <div className="plugin-settings__copy">
                  <div className="plugin-settings__title">
                    <h3>{plugin.label}</h3>
                    <span
                      className="plugin-settings__state"
                      data-available={available === undefined ? undefined : available}
                    >
                      {state}
                    </span>
                  </div>
                  <p>{DESKTOP_PLUGIN_SUMMARIES[plugin.selector] ?? plugin.description}</p>
                  {detected?.detail ? (
                    <p className="plugin-settings__detail">{detected.detail}</p>
                  ) : null}
                </div>
                <button
                  type="button"
                  role="switch"
                  className="settings-preview-switch plugin-settings__switch"
                  aria-label={`启用 ${plugin.label}`}
                  aria-checked={enabled}
                  data-checked={enabled}
                  disabled={!desktop}
                  onClick={() => setPluginEnabled(plugin.selector, plugin.label)}
                />
              </div>
            );
          })}
        </div>

        <section className="plugin-settings__comfy" aria-labelledby="plugin-settings-comfy-title">
          <div className="plugin-settings__head-copy">
            <h2 id="plugin-settings-comfy-title">ComfyUI 服务地址</h2>
            <p>可选。留空时自动探测 127.0.0.1:8188、8000 和 8189。</p>
          </div>
          <div className="plugin-settings__comfy-form">
            <input
              id="plugin-settings-comfy-url"
              className="plugin-settings__input"
              type="url"
              value={comfyUrlDraft}
              placeholder="自动探测 8188 / 8000 / 8189"
              aria-label="ComfyUI 服务地址"
              aria-invalid={comfyError ? true : undefined}
              aria-describedby={comfyError ? "plugin-settings-comfy-error" : undefined}
              disabled={!desktop || detecting}
              onChange={(event) => {
                setComfyUrlDraft(event.target.value);
                if (comfyError) setComfyError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.preventDefault();
                  void saveComfyUrl(comfyUrlDraft);
                }
              }}
            />
            <button
              type="button"
              className="plugin-settings__button plugin-settings__button--primary"
              disabled={!desktop || detecting}
              onClick={() => void saveComfyUrl(comfyUrlDraft)}
            >
              {detecting ? "检测中…" : "保存并检测"}
            </button>
            <button
              type="button"
              className="plugin-settings__button"
              disabled={!desktop || detecting}
              onClick={() => void saveComfyUrl("")}
            >
              恢复自动
            </button>
          </div>
          {comfyError ? (
            <p id="plugin-settings-comfy-error" className="plugin-settings__error" role="alert">
              {comfyError}
            </p>
          ) : null}
        </section>

        <p className="plugin-settings__note">
          开关变更会同步到首页「插件扩展」与 @ 引用列表。安装指引与完整详情请在首页「插件扩展」中查看。
        </p>
      </div>
    </div>
  );
}
