import { useContext, useRef, useState } from "react";
import { backendErrorMessage, toMediaSrc } from "../../lib/backend";
import { toast } from "../../lib/toast";
import { artifactFileName } from "./artifactNames";
import { CanvasAudioResultEdit } from "./CanvasAudioResultEdit";
import { AudioWaveIcon } from "./CanvasAudioNode";
import { CanvasVideoSeparationContext } from "./CanvasVideoSeparationMenu";
import { CanvasNodeTitle } from "./VideoGenerationNode";
import { exportArtifactToDesktop } from "./desktopActions";
import { useCanvas, useCanvasCommands } from "../canvas/canvasStore";
import type { OutputNodeData } from "./workspaceModel";
import "./CanvasAudioNode.css";

export function CanvasSeparatedAudioNode({ node, onRename, onPreview, onNodeDragStart }: {
  readonly node: OutputNodeData;
  readonly onRename: ((key: string, name: string) => Promise<void>) | undefined;
  readonly onPreview: (key: string) => void;
  readonly onNodeDragStart: (key: string, x: number, y: number, clientX: number, clientY: number) => void;
}) {
  const context = useContext(CanvasVideoSeparationContext);
  const playerRef = useRef<HTMLAudioElement>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [exporting, setExporting] = useState(false);
  const commands = useCanvasCommands();
  const selected = useCanvas(state => state.selection.nodeKey === node.key);
  const path = node.finalPath!;
  const download = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      if (await exportArtifactToDesktop(path, artifactFileName(node.name || "音频", path))) toast.success("音频已保存");
    } catch (error) { toast.error("下载失败：" + backendErrorMessage(error)); }
    finally { setExporting(false); }
  };
  return <div className={`canvas-separated-audio canvas-audio-node canvas-node-preview${selected ? " is-selected" : ""}`}
    style={{ width: 320, height: 146 }} data-connection-target={node.key}
    onMouseDown={event => {
      if ((event.target as Element).closest("button, input, textarea, audio")) return;
      commands.selectNode(node.key);
      onNodeDragStart(node.key, node.x, node.y, event.clientX, event.clientY);
    }}>
    <div className="canvas-node-toolbar">
      <span className="canvas-node-toolbar__type"><AudioWaveIcon className="canvas-node-toolbar__icon" />
        <CanvasNodeTitle title={node.name || "音频"} onRename={onRename ? name => {
          void onRename(node.key, name).catch(error => toast.error("改名失败：" + backendErrorMessage(error)));
        } : undefined} /></span>
      {duration != null ? <span className="canvas-node-toolbar__size">{Math.floor(duration / 60)}:{String(Math.floor(duration % 60)).padStart(2, "0")}</span> : null}
    </div>
    <audio ref={playerRef} hidden preload="metadata" src={toMediaSrc(path)} onLoadedMetadata={event => {
      const seconds = event.currentTarget.duration;
      if (Number.isFinite(seconds) && seconds > 0) setDuration(seconds);
    }} />
    <CanvasAudioResultEdit nodeKey={node.key} output={node} duration={duration} playerRef={playerRef}
      providerCatalog={context?.providers ?? []} exporting={exporting} onDownload={() => { void download(); }} onOpen={() => onPreview(node.key)} />
  </div>;
}
