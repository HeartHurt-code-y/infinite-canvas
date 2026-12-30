export const PROJECT_COVER_STORAGE_KEY = "infinite-canvas:project-covers:v1";
const FAVORITE_PROJECTS_STORAGE_KEY = "infinite-canvas:home-favorite-projects:v1";
const HOME_SEARCH_SESSION_KEY = "infinite-canvas:home:project-search:v1";
const HOME_SCROLL_SESSION_KEY = "infinite-canvas:home:scroll-y:v1";
const IMPORT_SOURCE_MAP_KEY = "infinite-canvas:home:import-sources:v1";

export function readProjectCovers(): Readonly<Record<string, string>> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(PROJECT_COVER_STORAGE_KEY) ?? "{}");
    if (stored && typeof stored === "object" && !Array.isArray(stored)) {
      return Object.fromEntries(
        Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
    }
  } catch {
    // Ignore damaged UI cache.
  }
  return {};
}

export function writeProjectCover(id: string, src: string | null): Readonly<Record<string, string>> {
  const next = { ...readProjectCovers() };
  if (src === null) delete next[id];
  else next[id] = src;
  try {
    localStorage.setItem(PROJECT_COVER_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  return next;
}

export function readFavoriteProjectIds(): readonly string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(FAVORITE_PROJECTS_STORAGE_KEY) ?? "[]");
    if (Array.isArray(stored)) {
      return stored.filter((item): item is string => typeof item === "string" && item.length > 0);
    }
  } catch {
    // Ignore damaged UI cache.
  }
  return [];
}

export function toggleFavoriteProjectId(id: string): { readonly ids: readonly string[]; readonly favorited: boolean } {
  const current = readFavoriteProjectIds();
  const exists = current.includes(id);
  const next = exists ? current.filter((item) => item !== id) : [id, ...current];
  try {
    localStorage.setItem(FAVORITE_PROJECTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  return { ids: next, favorited: !exists };
}

export function removeFavoriteProjectId(id: string): readonly string[] {
  const current = readFavoriteProjectIds();
  if (!current.includes(id)) return current;
  const next = current.filter((item) => item !== id);
  try {
    localStorage.setItem(FAVORITE_PROJECTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
  return next;
}

/** 对齐 LibTV 1.1.22 桌面首页项目卡片日期格式：YYYY/MM/DD。 */
export function formatHomeProjectDate(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}/${month}/${day}`;
}

export function readHomeSearch(): string {
  try {
    return sessionStorage.getItem(HOME_SEARCH_SESSION_KEY) ?? "";
  } catch {
    return "";
  }
}

export function writeHomeSearch(value: string): void {
  try {
    if (value) sessionStorage.setItem(HOME_SEARCH_SESSION_KEY, value);
    else sessionStorage.removeItem(HOME_SEARCH_SESSION_KEY);
  } catch {
    // Ignore session storage quota errors.
  }
}

export function readHomeScrollY(): number {
  try {
    const raw = sessionStorage.getItem(HOME_SCROLL_SESSION_KEY);
    if (!raw) return 0;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

export function writeHomeScrollY(scrollTop: number): void {
  try {
    if (scrollTop > 0) sessionStorage.setItem(HOME_SCROLL_SESSION_KEY, String(Math.round(scrollTop)));
    else sessionStorage.removeItem(HOME_SCROLL_SESSION_KEY);
  } catch {
    // Ignore session storage quota errors.
  }
}

/** 规范化本地导入路径集合签名，用于检测是否命中已有本地项目（含回收站）。 */
export function buildImportSourceSignature(paths: readonly string[]): string {
  return [...new Set(paths.map((item) => item.trim().replace(/[\\/]+/g, "/").toLowerCase()).filter(Boolean))]
    .sort()
    .join("|");
}

function readImportSourceMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(IMPORT_SOURCE_MAP_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[0] === "string" && typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

export function findCanvasIdByImportPaths(paths: readonly string[]): string | null {
  const signature = buildImportSourceSignature(paths);
  if (!signature) return null;
  const map = readImportSourceMap();
  return map[signature] ?? null;
}

export function recordImportSourceCanvas(paths: readonly string[], canvasId: string): void {
  const signature = buildImportSourceSignature(paths);
  if (!signature || !canvasId) return;
  const map = readImportSourceMap();
  map[signature] = canvasId;
  // 控制映射体积，仅保留最近 128 条。
  const entries = Object.entries(map);
  const trimmed = entries.length > 128 ? Object.fromEntries(entries.slice(entries.length - 128)) : map;
  try {
    localStorage.setItem(IMPORT_SOURCE_MAP_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors.
  }
}

export function forgetImportSourceCanvas(canvasId: string): void {
  if (!canvasId) return;
  const map = readImportSourceMap();
  let changed = false;
  for (const [key, value] of Object.entries(map)) {
    if (value === canvasId) {
      delete map[key];
      changed = true;
    }
  }
  if (!changed) return;
  try {
    localStorage.setItem(IMPORT_SOURCE_MAP_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors.
  }
}
