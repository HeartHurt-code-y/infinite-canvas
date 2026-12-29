import { isDesktopRuntime } from "./backend";

export interface ProjectExportSettings {
  readonly enabled: boolean;
  readonly directory: string | null;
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
      const directory =
        typeof rawDirectory === "string" && rawDirectory.trim() ? rawDirectory.trim() : null;
      const enabled = rawEnabled === true && directory !== null;
      result[key] = { enabled, directory };
    }
    return result;
  } catch {
    return {};
  }
}

export function readProjectExportSettings(canvasId: string): ProjectExportSettings {
  const all = readAllSettings();
  return all[canvasId] ?? { enabled: false, directory: null };
}

export function writeProjectExportSettings(canvasId: string, next: ProjectExportSettings): void {
  const all = readAllSettings();
  const directory = next.directory?.trim() || null;
  all[canvasId] = {
    enabled: next.enabled && directory !== null,
    directory,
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
