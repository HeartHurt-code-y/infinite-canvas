/*
 * 打开创作台独立窗口。
 *
 * 桌面端由 Tauri 打开创作台页面，浏览器预览在新标签页打开同一路径。
 */
import { invokeDesktopVoid, isDesktopRuntime } from "../../lib/ipc";
import { createEntryUrl } from "./createEntry";

export async function openCreateStudio(): Promise<void> {
  if (!isDesktopRuntime()) {
    window.open(createEntryUrl().toString(), "_blank", "noopener");
    return;
  }
  await invokeDesktopVoid("open_create_window");
}
