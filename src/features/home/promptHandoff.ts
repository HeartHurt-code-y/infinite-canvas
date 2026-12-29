import type { HomeComposerSubmitPayload } from "./DesktopHomePluginCatalog";

export interface PendingPromptHandoff {
  readonly id: string;
  readonly canvasId: string;
  readonly payload: HomeComposerSubmitPayload;
  readonly createdAt: number;
  readonly expiresAt: number;
}

/** 与原版 promptHandoff 对齐的 30 分钟有效期。 */
export const PROMPT_HANDOFF_TTL_MS = 30 * 60 * 1000;

const DB_NAME = "infinite-canvas-prompt-handoff";
const DB_VERSION = 1;
const STORE_NAME = "promptHandoff";

function indexedDbAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
        store.createIndex("canvasId", "canvasId", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开 promptHandoff 存储"));
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("promptHandoff 事务失败"));
    tx.onabort = () => reject(tx.error ?? new Error("promptHandoff 事务已取消"));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("promptHandoff 请求失败"));
  });
}

function isPendingPromptHandoff(value: unknown): value is PendingPromptHandoff {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<PendingPromptHandoff>;
  return (
    typeof entry.id === "string" &&
    typeof entry.canvasId === "string" &&
    !!entry.payload &&
    typeof entry.payload === "object" &&
    typeof entry.createdAt === "number" &&
    typeof entry.expiresAt === "number"
  );
}

/** 写入一条待消费的首页提交；画布消费或过期后清除。 */
export async function savePendingPromptHandoff(input: {
  readonly id: string;
  readonly canvasId: string;
  readonly payload: HomeComposerSubmitPayload;
}): Promise<void> {
  if (!indexedDbAvailable()) return;
  const db = await openDatabase();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = transactionDone(tx);
    const now = Date.now();
    const record: PendingPromptHandoff = {
      id: input.id,
      canvasId: input.canvasId,
      payload: input.payload,
      createdAt: now,
      expiresAt: now + PROMPT_HANDOFF_TTL_MS,
    };
    tx.objectStore(STORE_NAME).put(record);
    await done;
  } finally {
    db.close();
  }
}

export async function clearPendingPromptHandoff(id: string): Promise<void> {
  if (!indexedDbAvailable()) return;
  const db = await openDatabase();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = transactionDone(tx);
    tx.objectStore(STORE_NAME).delete(id);
    await done;
  } finally {
    db.close();
  }
}

/** 读取最新一条未过期的交接记录，同时清理过期或更早的残留记录。 */
export async function loadPendingPromptHandoff(): Promise<PendingPromptHandoff | null> {
  if (!indexedDbAvailable()) return null;
  const db = await openDatabase();
  try {
    const tx = db.transaction(STORE_NAME, "readwrite");
    const done = transactionDone(tx);
    const store = tx.objectStore(STORE_NAME);
    const all = await requestResult(store.getAll());
    const now = Date.now();
    const valid = all
      .filter(isPendingPromptHandoff)
      .filter((entry) => entry.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt);
    const keep = valid[0] ?? null;
    for (const entry of all) {
      const id = (entry as { readonly id?: unknown }).id;
      if (typeof id !== "string" || !keep || id !== keep.id) {
        if (typeof id === "string") store.delete(id);
      }
    }
    await done;
    return keep;
  } finally {
    db.close();
  }
}
