import { useEffect, useSyncExternalStore } from "react";
import * as v from "valibot";
import { isDesktopRuntime, notifyDesktop, subscribeBackendEvent } from "../../lib/ipc";
import type { AssetItem } from "../workspace/workspaceModel";
import { agentPreferencesSchema, customAgentSkillSchema } from "./createAgentModel";
import { readCreateLocalState, writeCreateLocalState } from "./createLocalState";

const favoritesKey = "create:favorites:results:v1";
const directorSkillFavoritesKey = "canvas-tv-director:skill-favorites";
const fileName = "create-library-preferences.json";
const archiveChanged = "create-library:archive-changed";
const archiveWriter = globalThis.crypto?.randomUUID?.() ?? String(Math.random());
const idList = v.array(v.string());
const archiveSchema = v.object({
  favoriteResults: v.optional(idList, []),
  favoriteAssets: v.optional(idList, []),
  favoriteSkills: v.optional(idList, []),
  directorSkillFavoritesMigrated: v.optional(v.boolean(), false),
  favoriteDirectorReferences: v.optional(idList, []),
  favoriteDirectorModels: v.optional(idList, []),
  selectedDirectorModels: v.optional(idList, []),
  removedRecords: v.optional(idList, []),
  removedResults: v.optional(idList, []),
  removedAssets: v.optional(idList, []),
  recordNames: v.optional(v.record(v.string(), v.string()), {}),
  agentPreferences: v.optional(agentPreferencesSchema, {}),
  agentSkills: v.optional(v.array(customAgentSkillSchema), []),
});
type Archive = v.InferOutput<typeof archiveSchema>;
let snapshot: { archive: Archive; loaded: boolean; error: unknown } = {
  archive: v.parse(archiveSchema, {}), loaded: false, error: null,
};
const subscribers = new Set<() => void>();
let loading: Promise<void> | undefined;
let writes = Promise.resolve();
let stopWatching: (() => void) | undefined;

function publish(next: typeof snapshot) {
  snapshot = next;
  for (const callback of subscribers) callback();
}

function subscribe(callback: () => void) {
  if (!subscribers.size) {
    const refresh = () => {
      void Promise.resolve(loading).catch(() => undefined).then(() => loadArchive(true)).catch(() => undefined);
    };
    if (isDesktopRuntime()) {
      stopWatching = subscribeBackendEvent(archiveChanged, v.string(), writer => { if (writer !== archiveWriter) refresh(); });
    } else {
      const onStorage = (event: StorageEvent) => { if (event.key === fileName || event.key === null) refresh(); };
      window.addEventListener("storage", onStorage);
      stopWatching = () => window.removeEventListener("storage", onStorage);
    }
    if (snapshot.loaded) refresh();
  }
  subscribers.add(callback);
  return () => {
    subscribers.delete(callback);
    if (!subscribers.size) {
      stopWatching?.();
      stopWatching = undefined;
    }
  };
}

function getSnapshot() { return snapshot; }

function readPreviousFavorites(key: string) {
  try {
    const result = v.safeParse(idList, JSON.parse(localStorage.getItem(key) ?? "[]"));
    return result.success ? result.output : [];
  } catch { return []; }
}

async function readArchive() {
  const data = await readCreateLocalState(fileName);
  const archive = v.parse(archiveSchema, data ?? { favoriteResults: readPreviousFavorites(favoritesKey) });
  return archive.directorSkillFavoritesMigrated ? archive : {
    ...archive,
    favoriteSkills: [...new Set([...archive.favoriteSkills, ...readPreviousFavorites(directorSkillFavoritesKey)])],
    directorSkillFavoritesMigrated: true,
  };
}

function loadArchive(refresh = false) {
  if (snapshot.loaded && !refresh) return Promise.resolve();
  loading ??= writes.then(readArchive).then(archive => {
    publish({ archive, loaded: true, error: null });
  }).catch(error => {
    publish({ ...snapshot, error });
    throw error;
  }).finally(() => { loading = undefined; });
  return loading;
}

export function updateCreateArchive(update: (archive: Archive) => Archive): Promise<void> {
  const operation = Promise.all([writes, loading?.catch(() => undefined)]).then(() => {
    const save = async () => {
      // The storyboard and Create studio each have their own WebView and archive snapshot.
      const archive = update(await readArchive());
      await writeCreateLocalState(fileName, archive);
      publish({ archive, loaded: true, error: null });
    };
    return navigator.locks ? navigator.locks.request(fileName, save) : save();
  });
  writes = operation.then(() => undefined, error => { publish({ ...snapshot, error }); });
  return operation.then(() => notifyDesktop(archiveChanged, archiveWriter));
}

export function toggleArchiveId(values: readonly string[], id: string): string[] {
  return values.includes(id) ? values.filter(value => value !== id) : [...values, id];
}

export function assetArchiveKey(asset: Pick<AssetItem, "id" | "source" | "providerConnectionId">): string {
  return `${asset.source ?? "cloud"}:${asset.providerConnectionId ?? ""}:${asset.id}`;
}

export function useCreateArchive() {
  const current = useSyncExternalStore(subscribe, getSnapshot);
  useEffect(() => { void loadArchive().catch(() => undefined); }, []);
  return current;
}
