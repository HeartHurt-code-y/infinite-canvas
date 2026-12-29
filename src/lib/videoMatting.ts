import type { MediaReferenceTarget } from "./backend";

export interface VideoMattingTask {
  readonly clientTaskId: string;
  readonly sourceNodeKey: string;
  readonly target: MediaReferenceTarget;
  readonly format: "WEBM";
  readonly previewSize?: { readonly width: number; readonly height: number };
}
