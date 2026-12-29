import { lazy, Suspense } from "react";
import type { CanvasPanoramaViewerProps } from "./CanvasPanoramaViewer";
const Viewer = lazy(() => import("./CanvasPanoramaViewer").then(module => ({ default: module.CanvasPanoramaViewer })));
export function CanvasPanoramaPreview(props: CanvasPanoramaViewerProps) {
  return <Suspense fallback={<div className="canvas-panorama-loading" role="status">正在载入全景查看器…</div>}><Viewer {...props} /></Suspense>;
}
