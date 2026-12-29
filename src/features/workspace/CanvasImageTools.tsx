import { useCallback, useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { ProviderCatalogEntry } from "../../lib/backend";
import { canvasStoryboardPreset } from "../../lib/canvasImagePresets";
import { lightDirectionLabel } from "../../lib/imageRelight";
import { modelParameterCapabilities } from "../../lib/modelCapabilities";
import type { PromptContentEditorSession } from "../../lib/promptContent";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { CanvasReferenceTools } from "./CanvasReferenceTools";
import { CanvasImageStyleMarket } from "./CanvasImageStyleMarket";
import { CanvasImageTranslation } from "./CanvasImageTranslation";
import { CanvasImagePresetMenu } from "./CanvasImagePresetMenu";
import { CanvasImagePromptOptimizer } from "./CanvasGptImagePromptOptimizer";
import { CanvasCameraControl } from "./CanvasCameraControl";
import { CanvasImageMarkingContext } from "./CanvasImageMarking";
import type { ConnectedAssetInput, GenNodeData, ImageNodeConfig, InheritedAssetInput } from "./workspaceModel";
import "./CanvasImageEditor.css";

type ImageNode = Extract<GenNodeData, { kind: "image" }>;

export function CanvasImageTools({ canvasId, node, active, inputs, sessionRef, presetTriggerRef, cameraTriggerRef, cameraOpenRequestId, providerCatalog, onChange, onStoryboardSelect, linkedStyle }: {
  readonly canvasId: string;
  readonly node: ImageNode;
  readonly active: boolean;
  readonly inputs: readonly (ConnectedAssetInput | InheritedAssetInput)[];
  readonly linkedStyle: boolean;
  readonly sessionRef: RefObject<PromptContentEditorSession | null>;
  readonly presetTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly cameraTriggerRef: RefObject<HTMLButtonElement | null>;
  readonly cameraOpenRequestId: number;
  readonly providerCatalog: readonly ProviderCatalogEntry[];
  readonly onChange: (config: ImageNodeConfig) => void;
  readonly onStoryboardSelect: (scene: string) => void;
}) {
  const [stylesOpen, setStylesOpen] = useState(false);
  const marking = useContext(CanvasImageMarkingContext);
  const markButton = useRef<HTMLButtonElement>(null);
  const upscale = node.config.imageMode === "upscale";
  const relight = node.config.relight;
  const storyboard = canvasStoryboardPreset(node.config.imagePreset?.scene);
  const closeStyles = useCallback(() => setStylesOpen(false), []);
  const [translating, setTranslating] = useState(false);
  const [optimizer, setOptimizer] = useState<"open" | "background" | null>(null);
  const closeOptimizer = useCallback((running: boolean) => setOptimizer(running ? "background" : null), []);
  const [footer, setFooter] = useState<HTMLElement | null>(null);
  const [translationHost, setTranslationHost] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setFooter(document.getElementById(`image-tools-${node.key}`)); }, [node.key]);
  useLayoutEffect(() => { setTranslationHost(document.getElementById(`image-translation-${node.key}`)); }, [node.key]);
  const closeTranslation = useCallback(() => setTranslating(false), []);
  const selectedModel = providerCatalog.find(entry => entry.provider.id === node.config.modelSelection.providerId)
    ?.models.find(model => model.definitionId === node.config.modelSelection.modelDefinitionId);
  const klingImage = selectedModel?.remoteModelId.trim().toLowerCase() === "kling-image-4.0"
    && selectedModel.operations.some(operation => operation === "text_to_image" || operation === "image_to_image");
  const optimizerLabel = klingImage ? "可灵 Image 4.0 提示词优化" : "gpt-image系列模型提示词优化";
  const getPresetCapabilities = () => {
    const hasPromptImage = sessionRef.current?.snapshot().items.some(item => item.kind === "media_reference"
      ? item.target.mediaType === "image" : item.kind === "attachment" && item.mediaType === "image") ?? false;
    return selectedModel ? modelParameterCapabilities(selectedModel.operationSchema,
      linkedStyle || node.config.styleReference != null || hasPromptImage || inputs.some(input => input.kind === "image" || input.kind === "video") ? "image_to_image" : "text_to_image", selectedModel.remoteModelId) : [];
  };
  useLayoutEffect(() => {
    if (!active || upscale || storyboard || !marking) return;
    marking.register({ targetKey: node.key, sessionRef, restoreFocus: () => markButton.current?.focus({ preventScroll: true }) });
    return () => marking.register(null);
  }, [active, upscale, storyboard, node.key, sessionRef, marking?.register]);
  return <>
    <CanvasReferenceTools node={node} active={active} />
    {node.config.multiAngle ? <span className="canvas-gen-node__tool-chip" data-tooltip={`水平环绕 ${node.config.multiAngle.rotation}° · 垂直俯仰 ${Math.max(-30, Math.min(60, node.config.multiAngle.tilt))}° · 缩放 ${node.config.multiAngle.scale / 10}`}>
      <LibTVMediaIcon name="rotate-3d" size={12} /><span>多角度</span>
      <button type="button" aria-label="关闭多角度参数" onClick={() => onChange({ ...node.config, multiAngle: undefined })}><LibTVMediaIcon name="close" size={12} /></button>
    </span> : null}
    {relight ? <span className="canvas-gen-node__tool-chip" data-tooltip={[
      relight.settings.direction && lightDirectionLabel(relight.settings.direction),
      relight.settings.brightness && `亮度 ${relight.settings.brightness}%`,
      relight.settings.color, relight.settings.rimDirection && "轮廓光", relight.reference && "打光参考图",
    ].filter(Boolean).join(" · ") || undefined}>
      <LibTVMediaIcon name="feature-glyph-light" size={12} /><span>打光</span>
      <button type="button" aria-label="关闭打光参数" onClick={() => onChange({ ...node.config, relight: undefined })}>
        <LibTVMediaIcon name="close" size={12} />
      </button>
    </span> : null}
    {!upscale && !storyboard ? <>
      <button ref={markButton} type="button" className="canvas-gen-node__tool-chip" aria-label="标记" aria-pressed={marking?.targetKey === node.key}
        onClick={() => { if (marking?.targetKey === node.key) marking.stop(); else marking?.start(); }}><LibTVMediaIcon name="mark" size={12} /><span>标记</span></button>
      <button type="button" className="canvas-gen-node__tool-chip" aria-pressed={linkedStyle || node.config.styleReference != null}
        disabled={linkedStyle} data-tooltip={linkedStyle ? "通过画布上的风格素材卡更换风格" : undefined}
        onClick={() => setStylesOpen(true)}><LibTVMediaIcon name="style" size={12} /><span>风格</span></button>
    </> : null}
    {footer && !upscale ? createPortal(<>
      <CanvasImagePresetMenu config={node.config} active={active} getCapabilities={getPresetCapabilities} triggerRef={presetTriggerRef}
        onChange={onChange} onStoryboardSelect={onStoryboardSelect} optimizerLabel={optimizerLabel} onOptimizePrompt={() => setOptimizer("open")} />
      {!storyboard ? <CanvasCameraControl config={node.config} active={active} triggerRef={cameraTriggerRef} openRequestId={cameraOpenRequestId} onChange={onChange} /> : null}
    </>, footer) : null}
    {translationHost && !upscale ? createPortal(<button type="button" aria-label="翻译提示词" data-tooltip="翻译提示词" onClick={() => setTranslating(true)}><LibTVMediaIcon name="translate" size={16} /></button>, translationHost) : null}
    {active && !upscale && stylesOpen ? <CanvasImageStyleMarket selected={node.config.styleReference} onSelect={styleReference => onChange({ ...node.config, styleReference })} onClose={closeStyles} /> : null}
    {active && !upscale && translating ? <CanvasImageTranslation canvasId={canvasId} node={node} sessionRef={sessionRef} providerCatalog={providerCatalog} onChange={onChange} onClose={closeTranslation} /> : null}
    {!upscale && optimizer ? <CanvasImagePromptOptimizer key={optimizerLabel} canvasId={canvasId} node={node} inputs={inputs} sessionRef={sessionRef}
      providerCatalog={providerCatalog} triggerRef={presetTriggerRef} onChange={onChange} onClose={closeOptimizer}
      open={active && optimizer === "open"} title={optimizerLabel} klingImage={klingImage} /> : null}
  </>;
}

