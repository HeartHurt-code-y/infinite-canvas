import { useEffect, useRef, type RefObject } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { isDesktopRuntime } from "../../lib/backend";

export function useShortDramaFileDrop(zone: RefObject<HTMLElement | null>, receive: (paths: string[]) => void, enabled: boolean) {
  const callback = useRef(receive);
  useEffect(() => { callback.current = receive; }, [receive]);
  useEffect(() => {
    if (!enabled || !isDesktopRuntime()) return;
    let active = true;
    const subscription = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!active || payload.type !== "drop" || !zone.current) return;
      const hit = document.elementFromPoint(payload.position.x / window.devicePixelRatio, payload.position.y / window.devicePixelRatio);
      if (hit && zone.current.contains(hit)) callback.current(payload.paths);
    });
    void subscription.catch(() => undefined);
    return () => { active = false; void subscription.then(unlisten => unlisten(), () => undefined); };
  }, [enabled, zone]);
}
