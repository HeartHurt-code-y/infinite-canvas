import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { canvasLibraryResourceLabel, canvasLibraryResourcePreview, type CanvasLibraryResource, type ConnectedLibraryResource } from "./canvasLibraryResources";
import "./CanvasDockLibrary.css";

const RESOURCE_ICON = { style: "style-cube", effect: "lens-aperture", guidance: "style-cube" } as const;

export function CanvasLibraryResourceCard({ resource, name, onReplace }: {
  readonly resource: CanvasLibraryResource;
  readonly name: string;
  readonly onReplace: () => void;
}) {
  const { src, colors } = canvasLibraryResourcePreview(resource);
  const kindLabel = canvasLibraryResourceLabel(resource);
  return (
    <div className="canvas-library-card" aria-label={kindLabel + "素材节点"}>
      <div className="canvas-library-card__title">
        <LibTVMediaIcon name={RESOURCE_ICON[resource.kind]} size={16} />
        <span>{name}</span>
      </div>
      <div className="canvas-library-card__cover">
        {src ? <img src={src} alt="" loading="lazy" draggable={false} referrerPolicy="no-referrer" /> :
          !colors?.length ? <LibTVMediaIcon name={RESOURCE_ICON[resource.kind]} size={40} /> : null}
        {colors?.length ? <div className="canvas-library-card__swatches" data-no-cover={!src}
          aria-label={colors.map(color => color.toUpperCase()).join(" ")}>
          {colors.map((color, index) => <span key={index} style={{ backgroundColor: color }} />)}
        </div> : null}
      </div>
      <button type="button" className="canvas-library-card__replace nodrag nopan" onClick={(event) => {
        event.stopPropagation();
        onReplace();
      }}>更换{kindLabel}</button>
    </div>
  );
}

export function CanvasLibraryResourceInputs({ inputs, onUnlink }: {
  readonly inputs: readonly ConnectedLibraryResource[];
  readonly onUnlink: (edgeId: string) => void;
}) {
  if (inputs.length === 0) return null;
  return (
    <div className="canvas-library-refs" aria-label="素材库引用">
      {inputs.map(({ edgeId, name, resource }) => (
        <span key={edgeId}>
          <LibTVMediaIcon name={RESOURCE_ICON[resource.kind]} size={14} />
          {name}
          <button type="button" aria-label={`断开引用：${name}`} onClick={() => onUnlink(edgeId)}>
            <LibTVMediaIcon name="close" size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}
