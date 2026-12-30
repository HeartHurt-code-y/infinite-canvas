import { isDesktopRuntime } from "./backend";

export interface ConnectedLocalFolder {
  readonly id: string;
  readonly path: string;
  readonly displayName: string;
  readonly attachedAt: number;
}

const STORAGE_KEY = "libtv:connected-local-folders-v1";

function normalizeFolderPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (/^[a-zA-Z]:[\\/]?$/.test(trimmed)) return `${trimmed.slice(0, 2)}\\`;
  return trimmed.replace(/[\\/]+$/, "");
}

function folderDisplayName(folderPath: string): string {
  const normalized = normalizeFolderPath(folderPath);
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) || normalized;
}

function readFolderMap(): Record<string, ConnectedLocalFolder[]> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return {};
    const map: Record<string, ConnectedLocalFolder[]> = {};
    for (const [key, list] of Object.entries(parsed as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      map[key] = list
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
        .map((item) => {
          const rawPath = item["path"];
          const rawId = item["id"];
          const rawDisplayName = item["displayName"];
          const rawAttachedAt = item["attachedAt"];
          const path = typeof rawPath === "string" ? normalizeFolderPath(rawPath) : "";
          const id = typeof rawId === "string" && rawId ? rawId : path;
          const displayName =
            typeof rawDisplayName === "string" && rawDisplayName.trim()
              ? rawDisplayName.trim()
              : folderDisplayName(path);
          const attachedAt = typeof rawAttachedAt === "number" ? rawAttachedAt : Date.now();
          return { id, path, displayName, attachedAt };
        })
        .filter((item) => item.path.length > 0);
    }
    return map;
  } catch {
    return {};
  }
}

function writeFolderMap(map: Record<string, ConnectedLocalFolder[]>): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
}

export function listConnectedLocalFolders(canvasId: string): ConnectedLocalFolder[] {
  const map = readFolderMap();
  return map[canvasId] ?? [];
}

export function attachLocalFolder(canvasId: string, directoryPath: string): ConnectedLocalFolder {
  const normalized = normalizeFolderPath(directoryPath);
  const map = readFolderMap();
  const current = map[canvasId] ?? [];
  const existing = current.find(
    (entry) => entry.path.toLowerCase() === normalized.toLowerCase(),
  );
  if (existing) return existing;
  const created: ConnectedLocalFolder = {
    id: `folder-${crypto.randomUUID()}`,
    path: normalized,
    displayName: folderDisplayName(normalized),
    attachedAt: Date.now(),
  };
  map[canvasId] = [...current, created];
  writeFolderMap(map);
  return created;
}

export function detachLocalFolder(canvasId: string, folderId: string): ConnectedLocalFolder[] {
  const map = readFolderMap();
  const current = map[canvasId] ?? [];
  const next = current.filter((entry) => entry.id !== folderId);
  map[canvasId] = next;
  writeFolderMap(map);
  return next;
}

export function relocateLocalFolder(
  canvasId: string,
  folderId: string,
  nextDirectoryPath: string,
): ConnectedLocalFolder | null {
  const normalized = normalizeFolderPath(nextDirectoryPath);
  if (!normalized) return null;
  const map = readFolderMap();
  const current = map[canvasId] ?? [];
  let updated: ConnectedLocalFolder | null = null;
  map[canvasId] = current.map((entry) => {
    if (entry.id !== folderId) return entry;
    updated = {
      ...entry,
      path: normalized,
      displayName: folderDisplayName(normalized),
    };
    return updated;
  });
  if (updated) writeFolderMap(map);
  return updated;
}

export async function checkLocalFoldersAvailability(
  canvasId: string,
): Promise<ReadonlyMap<string, boolean>> {
  const folders = listConnectedLocalFolders(canvasId);
  const result = new Map<string, boolean>();
  if (!isDesktopRuntime() || folders.length === 0) return result;
  const { exists } = await import("@tauri-apps/plugin-fs");
  await Promise.all(
    folders.map(async (folder) => {
      try {
        result.set(folder.id, await exists(folder.path));
      } catch {
        result.set(folder.id, false);
      }
    }),
  );
  return result;
}

export async function pickAndAttachLocalFolder(
  canvasId: string,
): Promise<ConnectedLocalFolder | null> {
  if (!isDesktopRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    directory: true,
    multiple: false,
    title: "连接本地文件夹",
  });
  if (typeof selected !== "string" || !selected.trim()) return null;
  return attachLocalFolder(canvasId, selected);
}
