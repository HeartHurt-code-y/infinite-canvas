import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/ibm-plex-sans";
import "@fontsource-variable/jetbrains-mono";
import "@fontsource-variable/noto-sans-sc";
import App from "./App";
import { installExternalLinkGuard } from "./lib/externalLinks";
import { formatRawBackendError, frontendLog } from "./lib/ipc";

let globalErrorHooksInstalled = false;

function installGlobalErrorLogging(): void {
  if (globalErrorHooksInstalled || typeof window === "undefined") return;
  globalErrorHooksInstalled = true;

  window.addEventListener("error", (event) => {
    const location = event.filename
      ? ` (${event.filename}:${event.lineno}:${event.colno})`
      : "";
    const detail =
      event.error != null ? ` | ${formatRawBackendError(event.error)}` : "";
    frontendLog("error", `[global] 未捕获异常：${event.message || "Script error"}${location}${detail}`);
  });

  window.addEventListener("unhandledrejection", (event) => {
    frontendLog(
      "error",
      `[global] 未处理的 Promise 拒绝：${formatRawBackendError(event.reason)}`,
    );
  });
}

export function renderApp(surface: ReactNode): void {
  installGlobalErrorLogging();
  // 桌面窗口里的外链交给系统浏览器，保留当前编辑界面。
  installExternalLinkGuard();
  createRoot(document.getElementById("root") as HTMLElement).render(
    <StrictMode><App>{surface}</App></StrictMode>,
  );
}
