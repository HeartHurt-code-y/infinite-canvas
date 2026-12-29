import { backendErrorMessage, notifyTaskEvent, refreshMediaUrlWithStagingFallback } from "../../lib/backend";
import { invokeDesktopVoid } from "../../lib/ipc";
import {
  exportMediaArtifactWithDialog,
  type ExportMediaArtifactResult,
  type ExportMediaDialogOptions,
} from "../../lib/mediaExport";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import {
  getActiveProjectExportDirectory,
  resolveProjectExportTargetPath,
} from "../../lib/projectExportSettings";
import type { AssetItem } from "./workspaceModel";

export async function copyTextToDesktopClipboard(text: string): Promise<void> {
  const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
  await writeText(text);
}

export async function revealDesktopItem(path: string): Promise<void> {
  const { revealItemInDir } = await import("@tauri-apps/plugin-opener");
  await revealItemInDir(path);
}

export async function openExternalUrl(url: string): Promise<void> {
  const { openUrl } = await import("@tauri-apps/plugin-opener");
  await openUrl(url);
}

/** Export the stable source to a user-selected path (with optional transcoding) without moving referenced media. */
export async function exportArtifactWithResult(
  sourcePath: string,
  fileName: string,
  options?: ExportMediaDialogOptions,
): Promise<ExportMediaArtifactResult | null> {
  return exportMediaArtifactWithDialog(sourcePath, fileName, {
    defaultDirMode: "source",
    ...options,
  });
}

/** Copy or convert the stable source to a user-selected filename without moving referenced media. */
export async function exportArtifactToDesktop(
  sourcePath: string,
  fileName: string,
  options?: ExportMediaDialogOptions,
): Promise<string | null> {
  const result = await exportArtifactWithResult(sourcePath, fileName, options);
  return result?.targetPath ?? null;
}

/** Save to Downloads without overwriting an existing file. */
export async function downloadArtifactToDesktop(sourcePath: string, fileName: string): Promise<string> {
  const [{ copyFile, exists, mkdir, open, remove }, { downloadDir, join }] = await Promise.all([
    import("@tauri-apps/plugin-fs"),
    import("@tauri-apps/api/path"),
  ]);
  const directory = getActiveProjectExportDirectory() ?? (await downloadDir());
  await mkdir(directory, { recursive: true });
  const extensionStart = fileName.lastIndexOf(".");
  const stem = extensionStart > 0 ? fileName.slice(0, extensionStart) : fileName;
  const extension = extensionStart > 0 ? fileName.slice(extensionStart) : "";
  for (let index = 0; ; index++) {
    const name = index === 0 ? fileName : stem + " (" + index + ")" + extension;
    const target = await join(directory, name);
    let reservation;
    try {
      reservation = await open(target, { write: true, createNew: true });
    } catch (error) {
      if (await exists(target)) continue;
      throw error;
    }
    try {
      await reservation.close();
      await copyFile(sourcePath, target);
      notifyTaskEvent("download", "下载完成", `已下载 ${target.split(/[\\/]/).at(-1) ?? fileName}`);
      return target;
    } catch (error) {
      await remove(target).catch(() => {});
      throw error;
    }
  }
}

export async function saveTextDocumentToDesktop(
  content: string,
  defaultPath: string,
  filterName: string,
  extensions = ["md", "markdown"],
): Promise<string | null> {
  const [{ save }, { writeTextFile }] = await Promise.all([
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/plugin-fs"),
  ]);
  const preset = await resolveProjectExportTargetPath(defaultPath);
  const filePath = preset.handled
    ? preset.targetPath
    : await save({
        defaultPath,
        filters: [{ name: filterName, extensions }],
      });
  if (!filePath) return null;
  await writeTextFile(filePath, content);
  notifyTaskEvent("export", "导出完成", `已导出 ${filePath.split(/[\\/]/).at(-1) ?? defaultPath}`);
  return filePath;
}

export async function saveManuscriptArchiveToDesktop(
  fileName: string,
  sections: Readonly<Record<string, string>>,
): Promise<string | null> {
  const [{ save }, { writeFile }, { strToU8, zipSync }] = await Promise.all([
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/plugin-fs"),
    import("fflate"),
  ]);
  const preset = await resolveProjectExportTargetPath(fileName);
  const target = preset.handled
    ? preset.targetPath
    : await save({ defaultPath: fileName, filters: [{ name: "ZIP 剧本", extensions: ["zip"] }] });
  if (!target) return null;
  await writeFile(target, zipSync(Object.fromEntries(Object.entries(sections).map(([name, text]) => [name, strToU8(text)]))));
  notifyTaskEvent("export", "导出完成", `已导出 ${target.split(/[\\/]/).at(-1) ?? fileName}`);
  return target;
}
export async function exportCanvasGroupArchive(
  name: string,
  entries: readonly { readonly path: string; readonly name: string }[],
  targetPath?: string,
): Promise<boolean> {
  if (targetPath) {
    await invokeDesktopVoid("export_canvas_group_archive", { target: targetPath, entries, createNew: true });
    return true;
  }
  const defaultZipName = `${name.replace(/[<>:"/\\|?*]/g, "_")}.zip`;
  const preset = await resolveProjectExportTargetPath(defaultZipName);
  let target: string | null;
  if (preset.handled) {
    target = preset.targetPath;
  } else {
    const { save } = await import("@tauri-apps/plugin-dialog");
    target = await save({
      title: "下载全部",
      defaultPath: defaultZipName,
      filters: [{ name: "ZIP", extensions: ["zip"] }],
    });
  }
  if (!target) return false;
  await invokeDesktopVoid("export_canvas_group_archive", { target, entries });
  return true;
}

/** Stream each selected original to the chosen directory. Existing files are kept intact. */
export async function exportAssetFilesToDesktop(assets: readonly AssetItem[]): Promise<{
  readonly saved: number;
  readonly failures: readonly string[];
} | null> {
  const [{ open: choosePath }, { open, exists, mkdir, remove }, { join }] = await Promise.all([
    import("@tauri-apps/plugin-dialog"),
    import("@tauri-apps/plugin-fs"),
    import("@tauri-apps/api/path"),
  ]);
  const presetDirectory = getActiveProjectExportDirectory();
  const directory =
    presetDirectory ??
    (await choosePath({ directory: true, multiple: false, title: "选择资产下载目录" }));
  if (typeof directory !== "string") return null;
  await mkdir(directory, { recursive: true });
  let saved = 0;
  const failures: string[] = [];
  for (const asset of assets) {
    try {
      const listed = asset.kind === "video" ? asset.videoUrl ?? asset.previewUrl : asset.previewUrl;
      const fetchAsset = (src: string | null | undefined) => {
        const url = toMediaProxyUrl(src, { assetId: asset.id });
        return url ? fetch(url) : Promise.reject(new Error("找不到可下载的源文件。"));
      };
      let response = await fetchAsset(listed).catch(() => null);
      if (!response?.ok) {
        await response?.body?.cancel();
        const refreshed = await refreshMediaUrlWithStagingFallback(asset, asset.kind, listed ?? null);
        if (!refreshed) throw new Error("找不到可下载的源文件。");
        response = await fetchAsset(refreshed);
      }
      if (!response.ok || !response.body) throw new Error(`素材读取失败（HTTP ${response.status}）。`);
      const name = asset.name.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").replace(/[. ]+$/, "") || "素材";
      const suffixIndex = name.lastIndexOf(".");
      let path = await join(directory, name);
      for (let number = 2; await exists(path); number += 1) {
        const base = suffixIndex > 0 ? name.slice(0, suffixIndex) : name;
        const suffix = suffixIndex > 0 ? name.slice(suffixIndex) : "";
        path = await join(directory, `${base} (${number})${suffix}`);
      }
      const reader = response.body.getReader();
      let file: Awaited<ReturnType<typeof open>> | undefined;
      let complete = false;
      try {
        file = await open(path, { write: true, createNew: true });
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          let offset = 0;
          while (offset < chunk.value.length) {
            const bytes = await file.write(chunk.value.subarray(offset));
            if (bytes <= 0) throw new Error("无法写入下载目录。");
            offset += bytes;
          }
        }
        await file.close();
        complete = true;
        saved += 1;
      } finally {
        if (!complete) {
          await reader.cancel().catch(() => undefined);
          if (file) {
            await file.close().catch(() => undefined);
            await remove(path).catch(() => undefined);
          }
        }
        reader.releaseLock();
      }
    } catch (error) {
      failures.push(`${asset.name}：${backendErrorMessage(error)}`);
    }
  }
  if (saved > 0 || failures.length > 0) {
    notifyTaskEvent(
      "download",
      failures.length > 0 ? "资产下载完成（部分失败）" : "下载完成",
      failures.length > 0 ? `已下载 ${saved} 项，${failures.length} 项失败` : `已下载 ${saved} 项资产`,
    );
  }
  return { saved, failures };
}
