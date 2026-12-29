import { createContext, useContext } from "react";
import type { MediaReferenceTarget, ProviderCatalogEntry } from "../../lib/backend";

export interface VideoMattingSession {
  readonly key: string;
  readonly target: MediaReferenceTarget;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly onClose: () => void;
  readonly onSettings: (trigger: HTMLButtonElement) => void;
  readonly onSubmit: (providerId: string) => Promise<void>;
}

export const CanvasVideoMattingContext = createContext<VideoMattingSession | null>(null);
export const CanvasVideoMattingActionContext = createContext<((key: string) => void) | null>(null);

export function useVideoMattingActive(key: string): boolean {
  return useContext(CanvasVideoMattingContext)?.key === key;
}
