import { createContext, useContext } from "react";
import { LibTVMediaIcon } from "./LibTVMediaIcon";

export const CanvasVideoOpeningContext = createContext<((key: string) => void) | null>(null);
export function CanvasVideoOpeningButton({ nodeKey, showLabel = false }: { readonly nodeKey: string; readonly showLabel?: boolean }) {
  const open = useContext(CanvasVideoOpeningContext);
  return <button type="button" aria-label="创意片头" data-tooltip="创意片头" disabled={!open}
    onClick={() => { document.querySelector<HTMLVideoElement>(`.react-flow__node[data-id="${CSS.escape(nodeKey)}"] video`)?.pause(); open?.(nodeKey); }}>
    <LibTVMediaIcon name="icon-storyboard-gen" size={16} />{showLabel ? <span>创意片头</span> : null}
  </button>;
}
