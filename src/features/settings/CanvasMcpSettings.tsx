import { useEffect, useState } from "react";

import { Icon } from "../../components/Icon";
import {
  backendErrorMessage,
  canvasMcpClient,
  formatRawBackendError,
  frontendLog,
  type CanvasMcpInfo,
} from "../../lib/backend";

/**
 * 全局设置里的 Codex 插件接入卡。
 *
 * 仅在本地 MCP 服务已启动时提供向 Codex 桌面端安装或更新插件的入口。
 */
export function CanvasMcpSettings() {
  const [info, setInfo] = useState<CanvasMcpInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installed, setInstalled] = useState(false);

  useEffect(() => {
    let active = true;
    void canvasMcpClient
      .info()
      .then((next) => {
        if (active) setInfo(next);
      })
      .catch((failure: unknown) => {
        if (!active) return;
        frontendLog("error", `[canvas-mcp] 读取连接信息失败：${formatRawBackendError(failure)}`);
        setError(backendErrorMessage(failure));
      });
    return () => {
      active = false;
    };
  }, []);

  async function installPlugin() {
    setInstalling(true);
    setInstalled(false);
    setError(null);
    try {
      await canvasMcpClient.installCodexPlugin();
      setInstalled(true);
    } catch (failure) {
      const message = backendErrorMessage(failure);
      setError(
        message.includes("already added from a different source")
          ? "Codex 中已有其他来源的同名市场，已保留原配置。请检查 infinite-canvas-local 的来源后重试。"
          : message,
      );
    } finally {
      setInstalling(false);
    }
  }

  return (
    <section className="canvas-mcp-settings" aria-labelledby="canvas-mcp-settings-title">
      <div className="provider-form__heading">
        <span className="settings-step">04</span>
        <div>
          <strong id="canvas-mcp-settings-title">Codex 接入</strong>
          <p>让 Codex 读取和编辑画布、配置模型。提交图片或视频生成任务可能产生费用。</p>
        </div>
        <span className="tos-status-badge" data-state={info?.running ? "enabled" : "loading"}>
          {info?.running ? (
            <Icon name="link-simple" aria-hidden="true" size="sm" />
          ) : (
            <Icon name="circle-notch" aria-hidden="true" size="sm" />
          )}
          {info == null ? (error ? "读取失败" : "检查中") : info.running ? "MCP 已启动" : "MCP 未启动"}
        </span>
      </div>

      {error ? (
        <p className="canvas-mcp-settings__error" role="alert">
          {error}
        </p>
      ) : null}
      {info?.error ? (
        <p className="canvas-mcp-settings__error" role="alert">
          {info.error}
        </p>
      ) : null}

      {info?.running && info.url ? (
        <div className="canvas-mcp-settings__command">
          <button
            type="button"
            className="canvas-mcp-settings__copy"
            disabled={installing}
            onClick={() => void installPlugin()}
          >
            {installing ? "正在安装…" : "安装或更新 Codex 插件"}
          </button>
          <p className="canvas-mcp-settings__hint" role="status">
            {installed
              ? "已安装并启用「无限画布」。保持画布运行，在 Codex 桌面端新会话中试试“列出我的画布”。"
              : "通过本机 Codex 桌面端注册本地插件市场并启用「无限画布」。使用时请保持画布运行。"}
          </p>
        </div>
      ) : null}
    </section>
  );
}
