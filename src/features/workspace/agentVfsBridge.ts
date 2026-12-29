import * as v from "valibot";

import { invokeDesktop } from "../../lib/ipc";

export const AGENT_VFS_VOLUMES = ["agent-context", "agent-skills", "coding-agent"] as const;

const vfsEntrySchema = v.object({
  name: v.string(),
  path: v.string(),
  isDir: v.boolean(),
  byteSize: v.number(),
  modifiedAt: v.number(),
});

const vfsReadSchema = v.object({
  path: v.string(),
  text: v.string(),
  truncated: v.boolean(),
  byteSize: v.number(),
});

const vfsWriteSchema = v.object({
  path: v.string(),
  byteSize: v.number(),
});

const vfsDeleteSchema = v.object({ deleted: v.boolean() });

export type AgentVfsEntry = v.InferOutput<typeof vfsEntrySchema>;
export type AgentVfsReadResult = v.InferOutput<typeof vfsReadSchema>;
export type AgentVfsWriteResult = v.InferOutput<typeof vfsWriteSchema>;
export type AgentVfsDeleteResult = v.InferOutput<typeof vfsDeleteSchema>;

export function vfsList(volume: string, path?: string): Promise<AgentVfsEntry[]> {
  return invokeDesktop("desktop_agent_vfs_list", v.array(vfsEntrySchema), {
    volume,
    ...(path ? { path } : {}),
  });
}

export function vfsRead(
  volume: string,
  path: string,
  offsetChars?: number,
  maxChars?: number,
): Promise<AgentVfsReadResult> {
  return invokeDesktop("desktop_agent_vfs_read", vfsReadSchema, {
    volume,
    path,
    ...(offsetChars !== undefined ? { offsetChars } : {}),
    ...(maxChars !== undefined ? { maxChars } : {}),
  });
}

export function vfsWrite(
  volume: string,
  path: string,
  content: string,
  append = false,
): Promise<AgentVfsWriteResult> {
  return invokeDesktop("desktop_agent_vfs_write", vfsWriteSchema, {
    volume,
    path,
    content,
    append,
  });
}

export function vfsDelete(volume: string, path: string): Promise<AgentVfsDeleteResult> {
  return invokeDesktop("desktop_agent_vfs_delete", vfsDeleteSchema, { volume, path });
}
