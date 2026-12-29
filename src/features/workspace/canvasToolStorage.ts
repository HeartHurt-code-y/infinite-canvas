type ToolStore = "groupPresets" | "layerCompositions";

function openToolsDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("infinite-canvas-local-tools", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("groupPresets", { keyPath: "id" });
      request.result.createObjectStore("layerCompositions", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("本地工具数据正在升级，请关闭其他应用窗口后重试。"));
  });
}

export async function canvasToolStorage<T>(store: ToolStore, mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await openToolsDatabase();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(store, mode);
      const request = operation(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onabort = () => reject(transaction.error ?? request.error ?? new Error("本地工具数据写入已中止。"));
      transaction.onerror = () => reject(transaction.error ?? request.error);
    });
  } finally {
    database.close();
  }
}
