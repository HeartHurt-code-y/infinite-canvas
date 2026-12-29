import { useRef, useState } from "react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { MediaExportMenuLayer } from "../../components/MediaExportMenu";
import { isDesktopRuntime } from "../../lib/ipc";
import {
  exportMediaArtifactWithDialog,
  exportSuccessToastMessage,
  inferMediaKindFromPath,
  type ExportMediaArtifactResult,
  type ExportMediaDialogOptions,
  type MediaExportSelection,
} from "../../lib/mediaExport";
import { toast } from "../../lib/toast";
import { sendCreateToolResultToCanvas } from "../../lib/createToolCanvasBridge";

export async function saveCreateResult(
  path: string,
  suggestedName?: string,
  options?: ExportMediaDialogOptions,
): Promise<ExportMediaArtifactResult | null> {
  const localName = path.split(/[\\/]/).at(-1) ?? path;
  const extension = suggestedName?.match(/\.([A-Za-z0-9]+)$/)?.[1] ?? localName.match(/\.([A-Za-z0-9]+)$/)?.[1];
  const title = suggestedName?.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "_").trim();
  const file = !title ? localName : extension && !title.toLowerCase().endsWith(`.${extension.toLowerCase()}`) ? `${title}.${extension}` : title;
  return exportMediaArtifactWithDialog(path, file, {
    defaultDirMode: "none",
    ...options,
  });
}

export function CreateToolResultActions({ src, path, name, label = "下载", canvasId }: {
  readonly src: string;
  readonly path?: string | null | undefined;
  readonly name: string;
  readonly label?: string | undefined;
  readonly canvasId?: string | undefined;
}) {
  const [pending, setPending] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [error, setError] = useState<unknown>();
  const downloadTrigger = useRef<HTMLButtonElement>(null);
  const desktop = isDesktopRuntime();
  const mediaKind = path ? inferMediaKindFromPath(path) : inferMediaKindFromPath(name);
  const supportsFormatMenu = mediaKind === "image" || mediaKind === "video";

  const save = async (selection?: MediaExportSelection) => {
    if (!path || pending) return;
    setPending(true);
    setError(null);
    try {
      const saved = await saveCreateResult(path, name, {
        mediaKind,
        ...(selection?.format !== undefined ? { format: selection.format } : {}),
        ...(selection?.gifOptions !== undefined ? { gifOptions: selection.gifOptions } : {}),
      });
      if (saved) toast.success(exportSuccessToastMessage(saved, mediaKind));
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  };
  return <>
    <div className="create-tool-inline">
      {desktop && path ? <>
        <button
          ref={downloadTrigger}
          type="button"
          disabled={pending}
          aria-haspopup={supportsFormatMenu ? "menu" : undefined}
          aria-expanded={supportsFormatMenu ? menuOpen : undefined}
          onClick={() => {
            if (supportsFormatMenu) setMenuOpen(open => !open);
            else void save();
          }}
        >
          {label}
        </button>
        {supportsFormatMenu ? (
          <MediaExportMenuLayer
            open={menuOpen && !pending}
            anchorRef={downloadTrigger}
            mediaKind={mediaKind}
            sourcePath={path}
            variant="create"
            align="start"
            preferAbove={false}
            followAnchor
            onSelect={selection => {
              setMenuOpen(false);
              void save(selection);
            }}
            onClose={() => setMenuOpen(false)}
          />
        ) : null}
        <button type="button" onClick={() => {
          setError(null);
          void import("@tauri-apps/plugin-opener").then(({ revealItemInDir }) => revealItemInDir(path)).catch(setError);
        }}>在文件夹中显示</button>
        <button type="button" disabled={pending} onClick={() => {
          setPending(true);
          setError(null);
          void sendCreateToolResultToCanvas(canvasId ? { kind: "open", canvasId } : { kind: "media", path }).catch(setError).finally(() => setPending(false));
        }}>去画布编辑</button>
      </> : <a href={src} download={name}>{label}</a>}
    </div>
    {error != null && <ErrorAlert error={error} />}
  </>;
}
