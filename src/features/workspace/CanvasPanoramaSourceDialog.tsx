import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { backendErrorMessage, type MediaReferenceTarget } from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import type { OutputNodeData, NodeModelSelection } from "./workspaceModel";
import { CanvasPanoramaPreview } from "./CanvasPanoramaPreview";
import type { CanvasLocalEditSource } from "./canvasDerivedImage";

export interface CanvasPanoramaSource {
  readonly nodeKey: string;
  readonly name: string;
  readonly target: MediaReferenceTarget;
  readonly output?: OutputNodeData | undefined;
  readonly modelSelection: NodeModelSelection;
}

export function CanvasPanoramaSourceDialog({ session, onClose }: { readonly session: CanvasPanoramaSource; readonly onClose: () => void }) {
  const [local, setLocal] = useState<{ src: string; source: CanvasLocalEditSource } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trap = useModalFocusTrap({ active: !local, onEscape: onClose });
  useEffect(() => {
    let alive = true;
    let release: (() => Promise<void>) | undefined;
    void prepareCanvasMediaSource(session.target).then(async media => {
      if (!alive) { await media.release(); return; }
      release = media.release;
      setLocal({ src: toMediaProxyUrl(media.src) ?? media.src, source: session.output ?? {
        key: session.nodeKey, name: session.name, finalPath: media.path, target: session.target,
      } });
    }).catch(failure => { if (alive) setError(backendErrorMessage(failure)); });
    return () => { alive = false; void release?.(); };
  }, [session]);
  return local ? <CanvasPanoramaPreview nodeKey={session.nodeKey} src={local.src} name={session.name}
    source={local.source} modelSelection={session.modelSelection} onClose={onClose} /> : createPortal(
    <div className="canvas-all-features-scrim"><section ref={trap.ref} {...trap.containerProps} role="dialog" aria-modal="true" aria-label="载入全景图" className="canvas-feature-edit">
      <header><h2>720° 全景预览</h2><button type="button" onClick={onClose}>关闭</button></header>
      {error ? <p role="alert">{error}</p> : <p role="status">正在读取全景素材…</p>}
    </section></div>, document.body);
}
