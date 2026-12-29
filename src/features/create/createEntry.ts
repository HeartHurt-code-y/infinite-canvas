import { getCurrentWindow } from "@tauri-apps/api/window";
import { isDesktopRuntime } from "../../lib/ipc";

const CREATE_ENTRY_PARAM = "view";
const CREATE_ENTRY_VALUE = "create";
const CREATE_WINDOW_LABEL = "create";

export type AppEntry = "studio" | "create";

export function createEntryUrl(): URL {
  const url = new URL(window.location.href);
  url.pathname = new URL("./create.html", url).pathname;
  url.searchParams.set(CREATE_ENTRY_PARAM, CREATE_ENTRY_VALUE);
  return url;
}

function resolveAppEntry(
  location: { readonly search: string; readonly hash: string },
  windowLabel: string | null,
): AppEntry {
  if (new URLSearchParams(location.search).get(CREATE_ENTRY_PARAM) === CREATE_ENTRY_VALUE) return "create";
  if (location.hash.replace(/^#/, "") === CREATE_ENTRY_VALUE) return "create";
  if (windowLabel === CREATE_WINDOW_LABEL) return "create";
  return "studio";
}

/**
 * 当前窗口的 Tauri 标签。
 *
 * 主入口兼容早期使用查询参数、hash 或窗口标签打开创作台的地址。
 */
export function currentWindowLabel(): string | null {
  if (!isDesktopRuntime()) return null;
  try {
    return getCurrentWindow().label;
  } catch {
    return null;
  }
}

/** 判定当前应该渲染哪个入口。 */
export function resolveCurrentEntry(): AppEntry {
  if (typeof window === "undefined") return "studio";
  return resolveAppEntry(window.location, currentWindowLabel());
}
