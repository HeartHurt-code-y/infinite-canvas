import * as v from "valibot";
import { invokeDesktop, invokeDesktopVoid } from "../../lib/ipc";

const projectLibrary = v.object({
  folders: v.array(v.object({ id: v.string(), name: v.string() })),
  projects: v.array(v.object({
    id: v.string(), title: v.string(), folderId: v.nullable(v.string()),
    trashedAt: v.nullable(v.number()), updatedAt: v.number(),
  })),
});

export type ProjectLibrary = v.InferOutput<typeof projectLibrary>;
export type ProjectAction =
  | { kind: "create_folder"; name: string }
  | { kind: "rename_folder"; folderId: string; name: string }
  | { kind: "remove_folder"; folderId: string }
  | { kind: "move"; canvasId: string; folderId: string | null }
  | { kind: "trash_many"; canvasIds: readonly string[] }
  | { kind: "trash" | "restore" | "purge"; canvasId: string };

export const canvasProjectClient = {
  list: () => invokeDesktop("list_canvas_project_library", projectLibrary),
  change: (action: ProjectAction) => invokeDesktopVoid("change_canvas_project", { action }),
};
