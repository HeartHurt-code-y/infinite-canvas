import * as v from "valibot";

/** Rust canvas_mcp / 画布保存命令广播的画布存档变更。 */
export const CANVAS_DOCUMENT_CHANGED_EVENT = "canvas-document-changed";

export const canvasDocumentChangedEventSchema = v.object({
  canvasId: v.string(),
  revision: v.number(),
  source: v.optional(v.picklist(["mcp", "save", "delete"])),
});
