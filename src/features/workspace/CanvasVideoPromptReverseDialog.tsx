import { useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { VIDEO_PROMPT_REVERSE_TITLE, videoPromptReverseModels } from "./canvasVideoPromptReverse";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { NodeModelSelection } from "./workspaceModel";

export function CanvasVideoPromptReverseDialog({ sourceName, catalog, ready, preferred, onConfirm, onSettings, onClose }: {
  readonly sourceName: string;
  readonly catalog: readonly ProviderCatalogEntry[];
  readonly ready: boolean;
  readonly preferred: NodeModelSelection;
  readonly onConfirm: (selection: NodeModelSelection) => void;
  readonly onSettings: () => void;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const modelId = useId();
  const [chosenValue, setChosenValue] = useState<string | null>(null);
  const options = useMemo(() => videoPromptReverseModels(catalog), [catalog]);
  const defaultValue = `${preferred.providerId}::${preferred.modelDefinitionId}`;
  const model = chosenValue === null
    ? options.find(option => option.value === defaultValue) ?? options[0]
    : options.find(option => option.value === chosenValue);
  const trap = useModalFocusTrap({ active: true, onEscape: onClose });
  const canChoose = ready && options.length > 0;

  return createPortal(
    <div className="canvas-all-features-scrim" onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <section ref={trap.ref} {...trap.containerProps} className="canvas-feature-edit canvas-feature-edit--reverse"
        role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <header>
          <h2 id={titleId}>{VIDEO_PROMPT_REVERSE_TITLE}</h2>
          <button type="button" aria-label="关闭" onClick={onClose}><LibTVMediaIcon name="feature-close" size={16} /></button>
        </header>
        <p className="canvas-feature-reverse__source" title={sourceName}>{sourceName}</p>
        <div className="canvas-feature-reverse__field">
          <label htmlFor={modelId}>反推模型</label>
          <CanvasSelect id={modelId} ariaLabel="反推模型" value={model?.value ?? ""} options={options}
            disabled={!canChoose} searchable={options.length > 8}
            triggerValue={model ? undefined : { label: ready ? "选择模型" : "正在读取模型…" }} onChange={setChosenValue} />
          {ready && !canChoose ? <p>请先在全局设置启用支持视频输入的文本模型。</p> : null}
        </div>
        <footer>
          {ready && !canChoose ? <button type="button" onClick={onSettings}>打开全局设置</button>
            : <button type="button" onClick={onClose}>取消</button>}
          <button type="button" className="canvas-feature-reverse__submit" disabled={!ready || !model}
            onClick={() => { if (ready && model) onConfirm(model.selection); }}>开始反推</button>
        </footer>
      </section>
    </div>, document.body,
  );
}
