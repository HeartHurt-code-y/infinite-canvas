import { useReactFlow } from "@xyflow/react";
import { GenerationInputChips } from "./MediaNodeViews";
import type { ConnectedAssetInput } from "./workspaceModel";

/** The same ordered references used by text generation, with no copied media state. */
export function CanvasTextReferences({ inputs, disabled, onUnlink, onReorder, onSelect }: {
  readonly inputs: readonly ConnectedAssetInput[];
  readonly disabled: boolean;
  readonly onUnlink: (edgeId: string) => void;
  readonly onReorder: (sourceKey: string, targetKey: string) => void;
  readonly onSelect: (key: string) => void;
}) {
  const flow = useReactFlow();
  if (!inputs.length) return null;
  return <fieldset className="canvas-text-references" disabled={disabled}>
    <legend className="sr-only">参考素材</legend>
    <GenerationInputChips inputs={inputs} imageOnly onUnlink={onUnlink}
      {...(!disabled ? { onReorder } : {})}
      onReveal={key => {
        onSelect(key);
        void flow.fitView({ nodes: [{ id: key }], duration: 220, padding: .5, maxZoom: 1 });
      }} />
  </fieldset>;
}
