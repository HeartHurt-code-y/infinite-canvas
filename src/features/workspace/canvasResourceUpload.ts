import { isDesktopRuntime, pickLocalMediaFiles } from "../../lib/backend";
import { invoke } from "@tauri-apps/api/core";

const TEXT_EXTENSIONS = ["txt", "md", "markdown"];
const DOCUMENT_EXTENSIONS = ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "pdf", "rtf"];
const UPLOAD_EXTENSIONS = [...TEXT_EXTENSIONS, ...DOCUMENT_EXTENSIONS];

export function isCanvasUploadText(path: string): boolean {
  return UPLOAD_EXTENSIONS.includes(path.split(".").pop()?.toLowerCase() ?? "");
}

export async function pickCanvasUploadFiles(): Promise<readonly string[]> {
  return pickLocalMediaFiles(undefined, {
    title: "选择要上传的素材文件",
    extraExtensions: UPLOAD_EXTENSIONS,
  });
}

export async function readCanvasUploadText(path: string): Promise<{ name: string; text: string }> {
  if (!isDesktopRuntime() || !isCanvasUploadText(path)) {
    throw new Error("不支持该文本文件格式。");
  }
  const name = path.split(/[\\/]/).pop() ?? path;
  const extension = name.split(".").pop()?.toLowerCase() ?? "";
  const isDocument = DOCUMENT_EXTENSIONS.includes(extension);
  const maxMb = isDocument ? 25 : 2;
  const maxBytes = maxMb * 1024 * 1024;
  const { readFile, stat } = await import("@tauri-apps/plugin-fs");
  try {
    const { size } = await stat(path);
    if (size > maxBytes) throw new Error(`文件不能超过 ${maxMb} MB。`);
    const bytes = await readFile(path);
    if (bytes.byteLength > maxBytes) throw new Error(`文件不能超过 ${maxMb} MB。`);
    const title = name.replace(/\.[^.]+$/, "") || name;
    if (isDocument) {
      const text = await invoke<string>("parse_canvas_upload_document", bytes, { headers: { "x-document-extension": extension } });
      return { name: title, text };
    }
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    let text: string;
    try {
      text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch (error) {
      if (encoding !== "utf-8") throw error;
      text = new TextDecoder("gb18030", { fatal: true }).decode(bytes);
    }
    if (!text.trim() || text.includes("\0")) throw new Error("文件为空或不包含可读文本。");
    return { name: title, text: text.replace(/\r\n?/g, "\n") };
  } catch (error) {
    const message = error && typeof error === "object" && "message" in error ? String(error.message) : String(error);
    throw new Error(name + "：" + message);
  }
}
