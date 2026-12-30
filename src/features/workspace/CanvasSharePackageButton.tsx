import { Check, Copy, Download, FileArchive, FileJson } from "lucide-react";
import { memo, useCallback, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { backendErrorMessage, isDesktopRuntime } from "../../lib/backend";
import {
  buildProjectShareZipBytes,
  type AutoExportItem,
} from "../../lib/projectExportSettings";
import { toast } from "../../lib/toast";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";

export interface CanvasSharePackageButtonProps {
  readonly projectName: string;
  readonly getSnapshotJson: () => string;
  readonly getExportItems: () => readonly AutoExportItem[];
}

function sanitizeFileStem(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1F]/g, "_").replace(/[. ]+$/, "").trim();
  return cleaned || "untitled-project";
}

function downloadBlobInBrowser(fileName: string, data: BlobPart, mime: string): void {
  const blob = new Blob([data], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const CanvasSharePackageButton = memo(function CanvasSharePackageButton({
  projectName,
  getSnapshotJson,
  getExportItems,
}: CanvasSharePackageButtonProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"json" | "zip" | null>(null);
  const [copied, setCopied] = useState(false);

  const layer = useFloatingLayerAnchor<HTMLDivElement>({
    open,
    anchorRef: triggerRef,
    align: "end",
    preferAbove: false,
    minWidth: 248,
    maxWidth: 272,
    maxHeight: 260,
    gap: 8,
  });

  const close = useCallback(() => setOpen(false), []);
  useDismissOnOutside(open, layer.ref, triggerRef, close, layer.layerId);
  useEscapeHandler({ canHandle: () => open, handle: close }, open);

  const handleExportJson = useCallback(async () => {
    setBusy("json");
    try {
      const json = getSnapshotJson();
      const fileName = `${sanitizeFileStem(projectName)}.workflow.json`;
      if (isDesktopRuntime()) {
        const [{ save }, { writeTextFile }] = await Promise.all([
          import("@tauri-apps/plugin-dialog"),
          import("@tauri-apps/plugin-fs"),
        ]);
        const target = await save({
          title: "导出工作流 JSON",
          defaultPath: fileName,
          filters: [{ name: "JSON 工作流", extensions: ["json"] }],
        });
        if (typeof target !== "string" || !target.trim()) return;
        await writeTextFile(target, json);
        toast.success("已导出工作流 JSON");
      } else {
        downloadBlobInBrowser(fileName, json, "application/json;charset=utf-8");
        toast.success("已下载工作流 JSON");
      }
      setOpen(false);
    } catch (failure) {
      toast.error(`导出工作流失败：${backendErrorMessage(failure)}`);
    } finally {
      setBusy(null);
    }
  }, [getSnapshotJson, projectName]);

  const handleExportZip = useCallback(async () => {
    setBusy("zip");
    try {
      const json = getSnapshotJson();
      const items = getExportItems();
      const zipBytes = await buildProjectShareZipBytes(projectName, json, items);
      const fileName = `${sanitizeFileStem(projectName)}.libtv-package.zip`;
      if (isDesktopRuntime()) {
        const [{ save }, { writeFile }] = await Promise.all([
          import("@tauri-apps/plugin-dialog"),
          import("@tauri-apps/plugin-fs"),
        ]);
        const target = await save({
          title: "导出本地项目分享包（ZIP）",
          defaultPath: fileName,
          filters: [{ name: "ZIP 项目包", extensions: ["zip"] }],
        });
        if (typeof target !== "string" || !target.trim()) return;
        await writeFile(target, zipBytes);
        toast.success(`已导出项目包（含 ${items.length} 项素材/文本）`);
      } else {
        const bytes = new Uint8Array(zipBytes.byteLength);
        bytes.set(zipBytes);
        downloadBlobInBrowser(fileName, bytes.buffer, "application/zip");
        toast.success("已下载项目包 ZIP");
      }
      setOpen(false);
    } catch (failure) {
      toast.error(`导出项目包失败：${backendErrorMessage(failure)}`);
    } finally {
      setBusy(null);
    }
  }, [getExportItems, getSnapshotJson, projectName]);

  const handleCopyJson = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(getSnapshotJson());
      setCopied(true);
      toast.success("已复制工作流 JSON 到剪贴板");
      window.setTimeout(() => setCopied(false), 1600);
    } catch (failure) {
      toast.error(`复制失败：${backendErrorMessage(failure)}`);
    }
  }, [getSnapshotJson]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="canvas-share-pkg__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        导出/分享
      </button>
      {open
        ? createPortal(
            <div
              ref={layer.ref}
              role="menu"
              aria-label="导出与分享项目"
              className="canvas-share-pkg__menu"
            >
              <div className="canvas-share-pkg__heading">
                <strong>本地导出与分享包</strong>
                <span>导出完整画布结构与本地素材，便于归档或分享给他人导入</span>
              </div>
              <button
                type="button"
                role="menuitem"
                className="canvas-share-pkg__item"
                disabled={busy !== null}
                onClick={() => {
                  void handleExportZip();
                }}
              >
                <FileArchive size={15} aria-hidden="true" />
                <div>
                  <strong>{busy === "zip" ? "正在打包 ZIP…" : "导出完整项目包（ZIP）"}</strong>
                  <span>含画布 JSON、文本 .txt、脚本 .csv 与本地媒体</span>
                </div>
                <Download size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                role="menuitem"
                className="canvas-share-pkg__item"
                disabled={busy !== null}
                onClick={() => {
                  void handleExportJson();
                }}
              >
                <FileJson size={15} aria-hidden="true" />
                <div>
                  <strong>{busy === "json" ? "正在导出…" : "导出工作流 JSON"}</strong>
                  <span>仅导出节点编排与参数快照</span>
                </div>
                <Download size={14} aria-hidden="true" />
              </button>
              <button
                type="button"
                role="menuitem"
                className="canvas-share-pkg__item"
                disabled={busy !== null}
                onClick={() => {
                  void handleCopyJson();
                }}
              >
                {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
                <div>
                  <strong>{copied ? "已复制工作流 JSON" : "复制工作流 JSON"}</strong>
                  <span>快速粘贴给其他成员或 Agent 复用</span>
                </div>
              </button>
            </div>,
            document.body,
          )
        : null}
    </>
  );
});
