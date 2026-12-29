import { appDataDir, join } from "@tauri-apps/api/path";
import { exists, mkdir, readTextFile, remove, rename, writeTextFile } from "@tauri-apps/plugin-fs";
import { isDesktopRuntime } from "../../lib/ipc";

export async function readCreateLocalState(file: string): Promise<unknown> {
  const path = isDesktopRuntime() ? await join(await appDataDir(), file) : null;
  const content = path === null ? localStorage.getItem(file) : await exists(path) ? await readTextFile(path) : null;
  return content === null ? null : JSON.parse(content) as unknown;
}

export async function writeCreateLocalState(file: string, state: unknown): Promise<void> {
  const content = JSON.stringify(state);
  if (!isDesktopRuntime()) {
    localStorage.setItem(file, content);
    return;
  }
  const directory = await appDataDir();
  await mkdir(directory, { recursive: true });
  const path = await join(directory, file);
  const temporary = `${path}.${crypto.randomUUID()}.tmp`;
  try {
    await writeTextFile(temporary, content);
    await rename(temporary, path);
  } finally {
    await remove(temporary).catch(() => undefined);
  }
}
