/**
 * 「全部功能」最近使用持久化存储：
 * 对齐 LibTV `canvas-all-features`（IndexedDB KV + 按 scope 串行 Promise 队列防并发覆写丢失）。
 * 首次在 IDB 无记录时，平滑迁移旧版 localStorage("canvas-all-features-recent")。
 */

const DB_NAME = "infinite-canvas-feature-state";
const STORE_NAME = "kv";
const DB_VERSION = 1;
const LEGACY_LOCAL_STORAGE_KEY = "canvas-all-features-recent";
const MAX_RECENT = 3;

interface StoredRecentRecord {
  readonly keys: readonly string[];
  readonly updatedAt: number;
}

const memoryFallback = new Map<string, StoredRecentRecord>();
const scopeQueues = new Map<string, Promise<unknown>>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function keyForScope(scope: string) {
  return `canvas-all-features:recent:${scope}`;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export async function featureStateKvGet<T>(storageKey: string): Promise<T | undefined> {
  const db = await openDb();
  if (!db) return undefined;
  return new Promise<T | undefined>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(storageKey);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

export async function featureStateKvSet<T>(storageKey: string, value: T): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(value, storageKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
      tx.onabort = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbGet(storageKey: string): Promise<StoredRecentRecord | undefined> {
  const db = await openDb();
  if (!db) return memoryFallback.get(storageKey);
  const value = await featureStateKvGet<StoredRecentRecord>(storageKey);
  return value ?? memoryFallback.get(storageKey);
}

async function idbSet(storageKey: string, value: StoredRecentRecord): Promise<void> {
  memoryFallback.set(storageKey, value);
  await featureStateKvSet(storageKey, value);
}

function enqueue<T>(scope: string, task: () => Promise<T>): Promise<T> {
  const storageKey = keyForScope(scope);
  const previous = scopeQueues.get(storageKey) ?? Promise.resolve();
  const next = previous.then(task, task);
  scopeQueues.set(storageKey, next);
  next.finally(() => {
    if (scopeQueues.get(storageKey) === next) scopeQueues.delete(storageKey);
  });
  return next;
}

function readLegacyLocalStorage(): readonly string[] {
  try {
    const raw = localStorage.getItem(LEGACY_LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

function sanitizeKeys(raw: unknown, normalize: (key: string) => string | undefined): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const canonical = normalize(item);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    result.push(canonical);
    if (result.length >= MAX_RECENT) break;
  }
  return result;
}

async function readOrMigrate(
  scope: string,
  normalize: (key: string) => string | undefined,
): Promise<readonly string[]> {
  const storageKey = keyForScope(scope);
  const existing = await idbGet(storageKey);
  if (existing && typeof existing === "object" && Array.isArray(existing.keys)) {
    return sanitizeKeys(existing.keys, normalize);
  }
  const migrated = sanitizeKeys(readLegacyLocalStorage(), normalize);
  if (migrated.length) {
    await idbSet(storageKey, { keys: migrated, updatedAt: Date.now() });
  }
  return migrated;
}

export function openRecentFeatureSession(
  scope: string,
  normalize: (key: string) => string | undefined,
  onUpdate: (keys: readonly string[]) => void,
) {
  let disposed = false;
  const emit = (keys: readonly string[]) => {
    if (!disposed) onUpdate(keys);
  };
  const ready = enqueue(scope, async () => {
    const keys = await readOrMigrate(scope, normalize);
    emit(keys);
  }).catch(() => {
    emit([]);
  });

  const record = (key: string) => {
    if (disposed) return Promise.resolve();
    const canonical = normalize(key);
    if (!canonical) return Promise.resolve();
    return enqueue(scope, async () => {
      const current = await readOrMigrate(scope, normalize);
      const next = [canonical, ...current.filter((item) => item !== canonical)].slice(0, MAX_RECENT);
      emit(next);
      await idbSet(keyForScope(scope), { keys: next, updatedAt: Date.now() });
    });
  };

  return {
    ready,
    record,
    dispose() {
      disposed = true;
    },
  };
}
