export const PROJECT_COVER_STORAGE_KEY = "infinite-canvas:project-covers:v1";
const FAVORITE_PROJECTS_STORAGE_KEY = "infinite-canvas:home-favorite-projects:v1";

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

export function formatHomeProjectDate(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}
