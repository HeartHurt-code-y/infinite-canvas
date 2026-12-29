import { useSyncExternalStore } from "react";

const KEY = "infinite-canvas:prompt-mention-enabled";
const CHANGE = "canvas-prompt-mention-enabled";
let unsavedPreference: boolean | undefined;

function readPreference(): boolean | undefined {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    const stored = window.localStorage.getItem(KEY);
    if (stored === "1" || stored === "0") return stored === "1";
  } catch {
    // The current window can still change the preference if storage is unavailable.
  }
  return undefined;
}

function subscribe(listener: () => void) {
  const sync = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) {
      unsavedPreference = undefined;
      listener();
    }
  };
  window.addEventListener(CHANGE, listener);
  window.addEventListener("storage", sync);
  return () => {
    window.removeEventListener(CHANGE, listener);
    window.removeEventListener("storage", sync);
  };
}

export function canvasAutoLinkEnabled(legacy?: boolean): boolean {
  return readPreference() ?? legacy ?? true;
}

export function useCanvasAutoLink(legacy?: boolean): boolean {
  return useSyncExternalStore(subscribe, () => canvasAutoLinkEnabled(legacy));
}

export function setCanvasAutoLink(enabled: boolean) {
  try {
    window.localStorage.setItem(KEY, enabled ? "1" : "0");
    unsavedPreference = undefined;
  } catch {
    unsavedPreference = enabled;
  }
  window.dispatchEvent(new Event(CHANGE));
}
