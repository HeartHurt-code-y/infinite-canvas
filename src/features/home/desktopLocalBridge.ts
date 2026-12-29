/**
 * 桌面首页本地能力桥：聊天文档暂存（对齐原版 stage/audit/read 管线，审核改为本地魔数校验）。
 * 命令实现见 `src-tauri/src/backend/desktop_local.rs`。
 */
import * as v from "valibot";

import { invokeDesktop } from "../../lib/ipc";

/** 与原版 `aa` 常量一致的聊天文档扩展名白名单。 */
export const CHAT_DOCUMENT_EXTENSIONS = ["pdf", "docx", "doc", "md", "markdown", "txt", "rtf"] as const;

export function isChatDocumentFileName(fileName: string): boolean {
  const ext = fileName.includes(".") ? (fileName.split(".").pop() ?? "").toLowerCase() : "";
  return (CHAT_DOCUMENT_EXTENSIONS as readonly string[]).includes(ext);
}

const stagedDocumentSchema = v.object({
  documentId: v.pipe(v.string(), v.regex(/^(?:pdf|docx|doc|md|markdown|txt|rtf)-[0-9a-f]{64}$/u)),
  fileName: v.string(),
  mimeType: v.string(),
  byteSize: v.number(),
  path: v.string(),
});

export type StagedChatDocument = v.InferOutput<typeof stagedDocumentSchema>;

/** 审核（本地魔数/编码校验）并按内容哈希暂存文档，同内容幂等复用。 */
export async function stageChatDocument(file: File): Promise<StagedChatDocument> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  return invokeDesktop("desktop_chat_document_stage", stagedDocumentSchema, {
    fileName: file.name,
    bytes: Array.from(bytes),
  });
}

export function resolveChatDocument(documentId: string): Promise<StagedChatDocument> {
  return invokeDesktop("desktop_chat_document_resolve", stagedDocumentSchema, { documentId });
}
