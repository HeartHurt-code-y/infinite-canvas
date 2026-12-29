import { createContext } from "react";
import type { MediaReferenceTarget, ProviderCatalogEntry } from "../../lib/backend";
import type { SubtitleEraseMode, SubtitleEraseRegion } from "../../lib/subtitleErase";

export interface VideoSubtitleEraseSession {
  readonly key: string;
  readonly target: MediaReferenceTarget;
  readonly mode: SubtitleEraseMode;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly onClose: () => void;
  readonly onSettings: () => void;
  readonly onSubmit: (providerId: string, locations: readonly SubtitleEraseRegion[]) => Promise<void>;
}
// Separate from the hot-reloaded view so all node renderers share one context identity.
export const CanvasVideoSubtitleEraseContext = createContext<VideoSubtitleEraseSession | null>(null);
export const CanvasSubtitleEraseActionsContext = createContext<((key: string, mode: SubtitleEraseMode) => void) | null>(null);
