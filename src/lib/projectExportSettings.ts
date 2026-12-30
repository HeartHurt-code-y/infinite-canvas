import { strToU8, zipSync } from "fflate";
import { isDesktopRuntime } from "./backend";

export interface ProjectExportSettings {
  readonly enabled: boolean;
  readonly directory: string | null;
  readonly autoExportAll: boolean;
}

export type AutoExportPauseReason =
  | "disk-full"
  | "directory-unavailable"
  | "directory-conflict"
  | "ledger-version-incompatible"
  | "unauthenticated";

export type AutoExportStatus =
  | { readonly state: "idle"; readonly exportedCount: number; readonly updatedAt?: number }
  | { readonly state: "running"; readonly completed: number; readonly total: number }
  | {
      readonly state: "paused";
      readonly reason: AutoExportPauseReason;
      readonly message: string;
    };

export type AutoExportItem =
  | {
      readonly nodeId: string;
      readonly name: string;
      readonly kind: "text";
      readonly content: string;
    }
  | {
      readonly nodeId: string;
      readonly name: string;
      readonly kind: "script";
      readonly csvRows: readonly (readonly string[])[];
    }
  | {
      readonly nodeId: string;
      readonly name: string;
      readonly kind: "media";
      readonly localPath: string;
      readonly ext?: string;
    };

export function describeAutoExportPauseReason(reason: AutoExportPauseReason): string {
  switch (reason) {
    case "disk-full":
      return "磁盘空间不足，自动导出已暂停，请释放空间后重试。";
    case "directory-unavailable":
      return "导出目录不可访问或磁盘已断开，请检查目录后重试。";
    case "directory-conflict":
      return "导出目录下的 AutoSave 被同名文件占用，请清理后重试。";
    case "ledger-version-incompatible":
      return "导出账本版本高于当前客户端支持范围，已保留现有目录和文件，请更新客户端后重试。";
    case "unauthenticated":
      return "登录状态已失效，重新登录后将自动继续导出。";
  }
}

export type ExportConflictAction = "replace" | "keep-both" | "cancel";

export interface ExportConflictRequest {
  readonly directory: string;
  readonly fileName: string;
  readonly targetPath: string;
}

type ConflictResolver = (request: ExportConflictRequest) => Promise<ExportConflictAction>;

const STORAGE_KEY = "libtv:project-export-settings-v1";
const GUIDE_SEEN_KEY = "libtv:project-export-settings-guide-seen-v1";

let activeExportCanvasId: string | null = null;
let conflictResolver: ConflictResolver | null = null;

export function setActiveExportCanvasId(canvasId: string | null): void {
  activeExportCanvasId = canvasId;
}

export function registerExportConflictResolver(resolver: ConflictResolver): () => void {
  conflictResolver = resolver;
  return () => {
    if (conflictResolver === resolver) conflictResolver = null;
  };
}

export function hasSeenExportSettingsGuide(): boolean {
  try {
    return localStorage.getItem(GUIDE_SEEN_KEY) === "1";
  } catch {
    return true;
  }
}

export function markExportSettingsGuideSeen(): void {
  try {
    localStorage.setItem(GUIDE_SEEN_KEY, "1");
  } catch {
    // Ignore localStorage quota/access errors.
  }
}

function readAllSettings(): Record<string, ProjectExportSettings> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const result: Record<string, ProjectExportSettings> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const entry = value as Record<string, unknown>;
      const rawDirectory = entry["directory"];
      const rawEnabled = entry["enabled"];
      const rawAutoExportAll = entry["autoExportAll"];
      const directory =
        typeof rawDirectory === "string" && rawDirectory.trim() ? rawDirectory.trim() : null;
      const enabled = rawEnabled === true && directory !== null;
      const autoExportAll = enabled && rawAutoExportAll === true;
      result[key] = { enabled, directory, autoExportAll };
    }
    return result;
  } catch {
    return {};
  }
}

export function readProjectExportSettings(canvasId: string): ProjectExportSettings {
  const all = readAllSettings();
  return all[canvasId] ?? { enabled: false, directory: null, autoExportAll: false };
}

export function writeProjectExportSettings(canvasId: string, next: ProjectExportSettings): void {
  const all = readAllSettings();
  const directory = next.directory?.trim() || null;
  const enabled = next.enabled && directory !== null;
  all[canvasId] = {
    enabled,
    directory,
    autoExportAll: enabled && next.autoExportAll,
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function getActiveProjectExportDirectory(): string | null {
  if (!isDesktopRuntime() || !activeExportCanvasId) return null;
  const settings = readProjectExportSettings(activeExportCanvasId);
  if (!settings.enabled || !settings.directory) return null;
  return settings.directory;
}

function sanitizeLeafFileName(fileName: string): string {
  const leaf = fileName.split(/[\\/]/).at(-1) ?? fileName;
  const cleaned = leaf.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").replace(/[. ]+$/, "").trim();
  return cleaned || "export";
}

export async function resolveUniqueFilePathInDir(directory: string, fileName: string): Promise<string> {
  const [{ exists, mkdir }, { join }] = await Promise.all([
    import("@tauri-apps/plugin-fs"),
    import("@tauri-apps/api/path"),
  ]);
  await mkdir(directory, { recursive: true });
  const safeName = sanitizeLeafFileName(fileName);
  const dot = safeName.lastIndexOf(".");
  const stem = dot > 0 ? safeName.slice(0, dot) : safeName;
  const ext = dot > 0 ? safeName.slice(dot) : "";
  for (let index = 0; ; index += 1) {
    const candidate = index === 0 ? safeName : `${stem} (${index})${ext}`;
    const fullPath = await join(directory, candidate);
    if (!(await exists(fullPath))) return fullPath;
  }
}

/**
 * Resolve a target file path inside the active project's default export directory.
 * Returns:
 * - `{ handled: false }` when default project export directory is disabled (caller should show Save As dialog);
 * - `{ handled: true, targetPath: null }` when user canceled a conflict prompt;
 * - `{ handled: true, targetPath: string }` when a target path is ready to write.
 */
export async function resolveProjectExportTargetPath(
  fileName: string,
): Promise<{ readonly handled: false } | { readonly handled: true; readonly targetPath: string | null }> {
  const directory = getActiveProjectExportDirectory();
  if (!directory) return { handled: false };

  const [{ exists, mkdir }, { join }] = await Promise.all([
    import("@tauri-apps/plugin-fs"),
    import("@tauri-apps/api/path"),
  ]);
  await mkdir(directory, { recursive: true });
  const safeName = sanitizeLeafFileName(fileName);
  const initialTarget = await join(directory, safeName);
  if (!(await exists(initialTarget))) {
    return { handled: true, targetPath: initialTarget };
  }

  if (conflictResolver) {
    const action = await conflictResolver({
      directory,
      fileName: safeName,
      targetPath: initialTarget,
    });
    if (action === "cancel") return { handled: true, targetPath: null };
    if (action === "replace") return { handled: true, targetPath: initialTarget };
  }

  return {
    handled: true,
    targetPath: await resolveUniqueFilePathInDir(directory, safeName),
  };
}

const AUTOSAVE_LEDGER_SCHEMA_VERSION = 1;
const AUTOSAVE_DIR_NAME = "AutoSave";
const AUTOSAVE_LEDGER_FILE = ".libtv-autosave-ledger.json";

interface AutoSaveLedgerEntry {
  readonly nodeId: string;
  readonly signature: string;
  readonly fileName: string;
  readonly exportedAt: number;
}

interface AutoSaveLedger {
  readonly schemaVersion: number;
  readonly canvasId: string;
  readonly updatedAt: number;
  readonly entries: Record<string, AutoSaveLedgerEntry>;
}

function encodeCsvWithBom(rows: readonly (readonly string[])[]): string {
  const escapeCell = (cell: string) => {
    const normalized = cell.replace(/\r?\n/g, " ");
    return /[",]/.test(normalized) ? `"${normalized.replace(/"/g, '""')}"` : normalized;
  };
  return "\uFEFF" + rows.map((row) => row.map(escapeCell).join(",")).join("\r\n");
}

function quickSignature(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${value.length}:${(hash >>> 0).toString(16)}`;
}

function inferExtensionFromPath(filePath: string, fallback = "bin"): string {
  const leaf = filePath.split(/[\\/]/).at(-1) ?? "";
  const dot = leaf.lastIndexOf(".");
  if (dot > 0 && dot < leaf.length - 1) {
    const ext = leaf.slice(dot + 1).replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
    if (ext) return ext;
  }
  return fallback;
}

function classifyAutoExportError(error: unknown): AutoExportPauseReason {
  const msg = error instanceof Error ? error.message : String(error);
  if (/ENOSPC|no space|disk full|空间不足|there is not enough space/i.test(msg)) {
    return "disk-full";
  }
  if (/unauthenticated|401|unauthorized/i.test(msg)) {
    return "unauthenticated";
  }
  return "directory-unavailable";
}

function itemAutoExportFileName(item: AutoExportItem): string {
  const stem = sanitizeLeafFileName(item.name || item.nodeId).replace(/\.[^.]+$/, "") || "item";
  const suffix = item.nodeId.slice(-6).replace(/[^a-zA-Z0-9_-]/g, "");
  const base = suffix ? `${stem}_${suffix}` : stem;
  if (item.kind === "text") return `${base}.txt`;
  if (item.kind === "script") return `${base}.csv`;
  const ext = item.ext?.replace(/^\./, "") || inferExtensionFromPath(item.localPath, "png");
  return `${base}.${ext}`;
}

export async function runProjectAutoExport(
  canvasId: string,
  items: readonly AutoExportItem[],
  onStatus?: (status: AutoExportStatus) => void,
): Promise<AutoExportStatus> {
  const settings = readProjectExportSettings(canvasId);
  if (!isDesktopRuntime() || !settings.enabled || !settings.autoExportAll || !settings.directory) {
    const idle: AutoExportStatus = { state: "idle", exportedCount: 0 };
    onStatus?.(idle);
    return idle;
  }

  try {
    const [{ exists, stat, mkdir, readTextFile, writeTextFile, copyFile }, { join }] =
      await Promise.all([import("@tauri-apps/plugin-fs"), import("@tauri-apps/api/path")]);

    const rootAvailable = await exists(settings.directory).catch(() => false);
    if (!rootAvailable) {
      const paused: AutoExportStatus = {
        state: "paused",
        reason: "directory-unavailable",
        message: describeAutoExportPauseReason("directory-unavailable"),
      };
      onStatus?.(paused);
      return paused;
    }

    const autoSaveDir = await join(settings.directory, AUTOSAVE_DIR_NAME);
    if (await exists(autoSaveDir).catch(() => false)) {
      const info = await stat(autoSaveDir).catch(() => null);
      if (info && !info.isDirectory) {
        const paused: AutoExportStatus = {
          state: "paused",
          reason: "directory-conflict",
          message: describeAutoExportPauseReason("directory-conflict"),
        };
        onStatus?.(paused);
        return paused;
      }
    } else {
      await mkdir(autoSaveDir, { recursive: true });
    }

    const ledgerPath = await join(autoSaveDir, AUTOSAVE_LEDGER_FILE);
    let ledger: AutoSaveLedger = {
      schemaVersion: AUTOSAVE_LEDGER_SCHEMA_VERSION,
      canvasId,
      updatedAt: Date.now(),
      entries: {},
    };
    if (await exists(ledgerPath).catch(() => false)) {
      try {
        const parsed = JSON.parse(await readTextFile(ledgerPath)) as Record<string, unknown>;
        const version = Number(parsed["schemaVersion"] ?? 1);
        if (Number.isFinite(version) && version > AUTOSAVE_LEDGER_SCHEMA_VERSION) {
          const paused: AutoExportStatus = {
            state: "paused",
            reason: "ledger-version-incompatible",
            message: describeAutoExportPauseReason("ledger-version-incompatible"),
          };
          onStatus?.(paused);
          return paused;
        }
        if (parsed["entries"] && typeof parsed["entries"] === "object") {
          ledger = {
            schemaVersion: AUTOSAVE_LEDGER_SCHEMA_VERSION,
            canvasId,
            updatedAt: Date.now(),
            entries: { ...(parsed["entries"] as Record<string, AutoSaveLedgerEntry>) },
          };
        }
      } catch {
        // Malformed ledger starts fresh without deleting exported files.
      }
    }

    const pending: Array<{ item: AutoExportItem; signature: string; fileName: string }> = [];
    for (const item of items) {
      const fileName = itemAutoExportFileName(item);
      const signature =
        item.kind === "text"
          ? `text:${quickSignature(item.content)}`
          : item.kind === "script"
            ? `script:${quickSignature(JSON.stringify(item.csvRows))}`
            : `media:${quickSignature(item.localPath)}`;
      const existing = ledger.entries[item.nodeId];
      if (existing && existing.signature === signature && existing.fileName === fileName) {
        const target = await join(autoSaveDir, fileName);
        if (await exists(target).catch(() => false)) continue;
      }
      pending.push({ item, signature, fileName });
    }

    if (pending.length === 0) {
      const done: AutoExportStatus = {
        state: "idle",
        exportedCount: Object.keys(ledger.entries).length,
        updatedAt: Date.now(),
      };
      onStatus?.(done);
      return done;
    }

    let completed = 0;
    const total = pending.length;
    onStatus?.({ state: "running", completed, total });

    for (const task of pending) {
      const targetPath = await join(autoSaveDir, task.fileName);
      if (task.item.kind === "text") {
        await writeTextFile(targetPath, task.item.content);
      } else if (task.item.kind === "script") {
        await writeTextFile(targetPath, encodeCsvWithBom(task.item.csvRows));
      } else {
        if (!(await exists(task.item.localPath).catch(() => false))) {
          completed += 1;
          onStatus?.({ state: "running", completed, total });
          continue;
        }
        await copyFile(task.item.localPath, targetPath);
      }
      ledger.entries[task.item.nodeId] = {
        nodeId: task.item.nodeId,
        signature: task.signature,
        fileName: task.fileName,
        exportedAt: Date.now(),
      };
      completed += 1;
      onStatus?.({ state: "running", completed, total });
    }

    await writeTextFile(
      ledgerPath,
      JSON.stringify({ ...ledger, updatedAt: Date.now() }, null, 2),
    );
    const finished: AutoExportStatus = {
      state: "idle",
      exportedCount: Object.keys(ledger.entries).length,
      updatedAt: Date.now(),
    };
    onStatus?.(finished);
    return finished;
  } catch (error) {
    const reason = classifyAutoExportError(error);
    const paused: AutoExportStatus = {
      state: "paused",
      reason,
      message: describeAutoExportPauseReason(reason),
    };
    onStatus?.(paused);
    return paused;
  }
}

export async function buildProjectShareZipBytes(
  projectName: string,
  snapshotJson: string,
  items: readonly AutoExportItem[],
): Promise<Uint8Array> {
  const archive: Record<string, Uint8Array> = {
    "project.json": strToU8(snapshotJson),
    "manifest.json": strToU8(
      JSON.stringify(
        {
          schemaVersion: 1,
          projectName,
          exportedAt: new Date().toISOString(),
          itemCount: items.length,
        },
        null,
        2,
      ),
    ),
  };

  const canReadFs = isDesktopRuntime();
  const fsMod = canReadFs ? await import("@tauri-apps/plugin-fs") : null;
  const usedNames = new Set<string>(["project.json", "manifest.json"]);

  for (const item of items) {
    let leaf = itemAutoExportFileName(item);
    let idx = 1;
    while (usedNames.has(`assets/${leaf}`)) {
      const dot = leaf.lastIndexOf(".");
      leaf = dot > 0 ? `${leaf.slice(0, dot)}_${idx}${leaf.slice(dot)}` : `${leaf}_${idx}`;
      idx += 1;
    }
    const zipKey = `assets/${leaf}`;
    if (item.kind === "text") {
      archive[zipKey] = strToU8(item.content);
      usedNames.add(zipKey);
    } else if (item.kind === "script") {
      archive[zipKey] = strToU8(encodeCsvWithBom(item.csvRows));
      usedNames.add(zipKey);
    } else if (fsMod) {
      try {
        if (await fsMod.exists(item.localPath)) {
          archive[zipKey] = await fsMod.readFile(item.localPath);
          usedNames.add(zipKey);
        }
      } catch {
        // Skip unreadable external file rather than aborting entire package export.
      }
    }
  }

  return zipSync(archive, { level: 6 });
}
