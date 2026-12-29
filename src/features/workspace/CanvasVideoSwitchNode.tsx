import { useCallback, useEffect, useId, useMemo, useRef, useState, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { CanvasSelect } from "../../components/CanvasSelect";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { backendErrorMessage } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import type { PromptContentEditorSession } from "../../lib/promptContent";
import { videoPreparationClient, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { FloatingLayerParentContext } from "../create/floatingLayerFamily";
import { CanvasReferenceTools } from "./CanvasReferenceTools";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { PromptMentionInput } from "./PromptNodeViews";
import { videoSwitchDurationIssue, videoSwitchModels, VIDEO_SWITCH_MODES } from "./videoSwitch";
import { CanvasNodeTitle } from "./VideoGenerationNode";
import type { ConnectedAssetInput, GenNodeData, VideoNodeConfig } from "./workspaceModel";
import "./CanvasVideoSwitchNode.css";

const VIDEO = ["video"] as const;
const IMAGE = ["image"] as const;
const HELP = [
  { image: "element-replacement.webp", description: "只替换参考视频中你指定的部分，其余保持不变。" },
  { image: "motion-transfer.webp", description: "只保持参考视频的动作，其余内容根据替换的素材重新生成。" },
] as const;

type Props = Pick<ComponentProps<typeof import("./MediaNodeViews").CanvasGenNode>,
  "providerCatalog" | "connectedInputs" | "mentionCandidates" | "aliveCanvasNodeKeys" |
  "registerPromptInput" | "onUnlink" | "onReorderInput" | "onStartGeneration" | "onVideoConfigChange" | "onSelect" |
  "selected" | "starting" | "activeTask" | "latestTask" | "onOpenTask" | "startError" | "onRename"
> & { readonly node: Extract<GenNodeData, { kind: "video" }> };

export function CanvasVideoSwitchNode({
  node, providerCatalog, connectedInputs, mentionCandidates, aliveCanvasNodeKeys, registerPromptInput,
  onUnlink, onReorderInput, onStartGeneration, onVideoConfigChange, onSelect, selected, starting, activeTask,
  latestTask, onOpenTask, startError, onRename,
}: Props) {
  const [panel, setPanel] = useState<"help" | "settings" | null>(null);
  const [helpStep, setHelpStep] = useState<0 | 1>(0);
  const [probeState, setProbeState] = useState<{ key: string; metadata?: VideoPreparationProbe; error?: string } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const help = useRef<HTMLButtonElement>(null);
  const settings = useRef<HTMLButtonElement>(null);
  const prompt = useRef<PromptContentEditorSession | null>(null);
  const descriptionId = useId();
  const panelId = useId();
  const { ref: popup, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open: panel != null, anchorRef: panel === "help" ? help : settings, preferAbove: false,
    ...(panel === "help" ? { placement: "right-start", minWidth: 280, maxWidth: 280 } : { minWidth: 278 }),
    gap: 8, followAnchor: true, fitContent: true,
  });
  const close = useCallback(() => setPanel(null), []);
  useDismissOnOutside(panel != null, popup, panel === "help" ? help : settings, close, layerId);
  useEscapeHandler({ canHandle: () => panel != null, handle: () => {
    close();
    (panel === "help" ? help : settings).current?.focus({ preventScroll: true });
  } }, panel != null);
  const setPrompt = useCallback((session: PromptContentEditorSession | null) => { prompt.current = session; }, []);
  const modelOptions = useMemo(() => videoSwitchModels(providerCatalog), [providerCatalog]);
  const model = modelOptions.find(item => item.selection.providerId === node.config.modelSelection.providerId &&
    item.selection.modelDefinitionId === node.config.modelSelection.modelDefinitionId);
  const resolution = String(node.config.parameterValues["resolution"] ?? "720p");
  const source = connectedInputs.find(input => input.kind === "video");
  const images = useMemo(() => connectedInputs.filter(input => input.kind === "image"), [connectedInputs]);
  const candidates = useMemo(() => mentionCandidates.filter(candidate => candidate.canvasNodeKey === source?.key ||
    images.some(input => input.key === candidate.canvasNodeKey)), [mentionCandidates, source?.key, images]);
  const sourceTarget = source?.target;
  const sourceToken = sourceTarget ? JSON.stringify(sourceTarget) : "";
  useEffect(() => {
    if (!sourceToken) return;
    let current = true;
    const target = JSON.parse(sourceToken) as NonNullable<ConnectedAssetInput["target"]>;
    void videoPreparationClient.probe(target).then(metadata => {
      if (current) setProbeState({ key: sourceToken, metadata });
    }, error => {
      if (current) setProbeState({ key: sourceToken, error: backendErrorMessage(error) });
    });
    return () => { current = false; };
  }, [sourceToken]);
  const probe = sourceToken && probeState?.key === sourceToken ? probeState : null;
  const metadata = probe?.metadata;
  const duration = Math.floor(metadata?.durationSeconds ?? 0);
  const seconds = `${String(Math.floor(duration / 60)).padStart(2, "0")}:${String(duration % 60).padStart(2, "0")}`;
  const imageLimit = model?.maxImages ?? 30;
  const busy = starting || activeTask != null;
  useEffect(() => {
    if (busy && panel === "settings") close();
  }, [busy, close, panel]);
  const inputError = probe?.error ?? (metadata && model ? videoSwitchDurationIssue(model, metadata.durationSeconds) : null) ??
    (images.length > imageLimit ? `当前模型最多支持 ${imageLimit} 张替换素材。` : null);
  const mode = node.config.videoSwitch ?? "swap";
  const change = (config: Partial<VideoNodeConfig>) => onVideoConfigChange(node.key, { ...node.config, ...config });
  const insertReference = (key: string) => {
    const candidate = candidates.find(item => item.canvasNodeKey === key);
    if (candidate) prompt.current?.insertReference(candidate);
  };
  const sourceSrc = toMediaProxyUrl(source?.previewUrl);
  const keyForModel = (item: NonNullable<typeof model>) => JSON.stringify(item.selection);

  return (
    <div className={`canvas-video-switch-node${selected ? " is-selected" : ""}`}
      onFocus={event => { if (!selected && event.currentTarget.contains(event.target)) onSelect(node.key); }}>
      <header className="canvas-video-switch__title">
        <LibTVMediaIcon name="remix" size={16} />
        <CanvasNodeTitle title={node.name ?? "元素替换"} onRename={onRename ? name => onRename(node.key, name) : undefined} />
        <button ref={help} type="button" className="nodrag nopan" aria-label="查看使用说明" aria-expanded={panel === "help"}
          aria-controls={panel === "help" ? panelId : undefined} onClick={() => { setHelpStep(0); setPanel(panel === "help" ? null : "help"); }}>
          <span aria-hidden="true">ⓘ</span>
        </button>
      </header>
      <div className="canvas-video-switch__body">
        <div className="canvas-video-switch__tabs nodrag nopan" role="tablist" aria-label="生成模式"
          onKeyDown={event => {
            if (busy || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            event.stopPropagation();
            const next = event.key === "Home" ? "swap" : event.key === "End" ? "motion" : mode === "swap" ? "motion" : "swap";
            change({ videoSwitch: next });
            event.currentTarget.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.focus();
          }}>
          {VIDEO_SWITCH_MODES.map(item => <button key={item.value} type="button" role="tab" data-mode={item.value}
            aria-selected={mode === item.value} tabIndex={mode === item.value ? 0 : -1} disabled={busy}
            onClick={() => change({ videoSwitch: item.value })}>{item.label}</button>)}
        </div>
        <section className="canvas-video-switch__section">
          <div className="canvas-video-switch__label"><span>参考视频</span><span>{metadata ? `${seconds} · ${metadata.width}×${metadata.height}` : null}</span></div>
          <div className="canvas-video-switch__source nodrag nopan">
            {source ? <>
              {sourceSrc ? <video src={sourceSrc} aria-label={source.name} controls playsInline preload="metadata" /> : <span>{source.name}</span>}
              <div className="canvas-video-switch__tile-actions">
                <button type="button" disabled={busy} onClick={() => insertReference(source.key)} aria-label="引用参考视频">@</button>
                <button type="button" disabled={busy} onClick={() => onUnlink(source.edgeId)} aria-label="移除参考视频">×</button>
              </div>
            </> : <CanvasReferenceTools node={node} active disabled={busy} kinds={VIDEO} limit={1} />}
          </div>
        </section>
        <section className="canvas-video-switch__section">
          <div className="canvas-video-switch__label"><span>替换素材</span><span>{images.length} / {imageLimit}</span></div>
          <div className="canvas-video-switch__materials nodrag nopan nowheel">
            {images.map((input, index) => (
              <div className="canvas-video-switch__tile" key={input.key} draggable={!busy}
                data-tooltip={`图片${index + 1} · ${input.name}`}
                onDragStart={event => { event.stopPropagation(); setDragged(input.key); event.dataTransfer.setData("text/plain", input.key); }}
                onDragEnd={() => setDragged(null)}
                onDragOver={event => { if (dragged) event.preventDefault(); }}
                onDrop={event => {
                  if (!dragged) return;
                  event.preventDefault();
                  event.stopPropagation();
                  onReorderInput(node.key, dragged, input.key);
                  setDragged(null);
                }}>
                {input.previewUrl ? <img src={input.previewUrl} alt={input.name} draggable={false} /> : <span>{input.name}</span>}
                <span className="canvas-video-switch__index">{index + 1}</span>
                <div className="canvas-video-switch__tile-actions">
                  <button type="button" disabled={busy} data-tooltip="插入引用 · Alt + 方向键调整顺序" onKeyDown={event => {
                    if (busy || !event.altKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    const other = images[index + (event.key === "ArrowLeft" ? -1 : 1)];
                    if (other) onReorderInput(node.key, input.key, other.key);
                  }} onClick={() => insertReference(input.key)} aria-label={`引用图片 ${index + 1}`}>@</button>
                  <button type="button" disabled={busy} onClick={() => onUnlink(input.edgeId)} aria-label={`移除图片 ${index + 1}`}>×</button>
                </div>
              </div>
            ))}
            {images.length < imageLimit ? <div className="canvas-video-switch__add"><CanvasReferenceTools node={node} active disabled={busy} kinds={IMAGE} limit={imageLimit} /></div> : null}
          </div>
        </section>
        <section className="canvas-video-switch__section">
          <div className="canvas-video-switch__label">生成设置</div>
          <button ref={settings} type="button" className="canvas-video-switch__settings nodrag nopan" disabled={busy}
          aria-label="生成设置" aria-haspopup="dialog" aria-expanded={panel === "settings"} aria-controls={panel === "settings" ? panelId : undefined}
            onClick={() => setPanel(panel === "settings" ? null : "settings")}>
            <LibTVMediaIcon name="icon-video-gen" size={14} />
            <span>{model ? `${model.label} · ${resolution.toUpperCase()}` : "选择模型与分辨率"}</span>
            <LibTVMediaIcon name="feature-chevron" size={10} />
          </button>
        </section>
        <section className="canvas-video-switch__section">
          <div id={descriptionId} className="canvas-video-switch__label">描述</div>
          <div className="canvas-video-switch__prompt nodrag nopan nowheel" inert={busy}>
            <PromptMentionInput nodeKey={node.key} candidates={candidates} aliveCanvasNodeKeys={aliveCanvasNodeKeys}
              registerInput={registerPromptInput} onSession={setPrompt} labelledBy={descriptionId} connectedOnly
              placeholder={mode === "motion" ? "描述迁移后的角色、场景，@引用素材" : "描述要替换的元素，@引用素材"} />
          </div>
        </section>
        {inputError || startError ? <div className="canvas-video-switch__error" role="alert">{inputError ?? startError}</div> : null}
        <div className="canvas-video-switch__footer nodrag nopan">
          {latestTask && !starting ? <button type="button" onClick={() => onOpenTask(latestTask.id)} aria-label="查看生成任务">
            {activeTask ? "生成中…" : "任务记录"}
          </button> : null}
          <button type="button" disabled={busy || !metadata || !model || !!inputError}
            onClick={() => onStartGeneration(node.key)}>{starting ? "正在提交…" : "开始生成"}</button>
        </div>
      </div>
      {panel ? createPortal(
        <div ref={popup} id={panelId} className={`canvas-video-switch__popover nodrag nopan nowheel${panel === "help" ? " canvas-video-switch__guide" : ""}`} role="dialog"
          aria-label={panel === "help" ? "查看使用说明" : "生成设置"} onPointerDown={event => event.stopPropagation()}>
          <FloatingLayerParentContext.Provider value={layerId}>
          {panel === "settings" ? <>
            {modelOptions.length === 0 ? <p>请在全局设置中启用支持视频参考的 Seedance 2.5 或海螺 H3。</p> : <>
              <span>模型</span>
              <CanvasSelect ariaLabel="模型" value={model ? keyForModel(model) : ""} options={modelOptions.map(item => {
                const durationIssue = metadata ? videoSwitchDurationIssue(item, metadata.durationSeconds) : null;
                const issue = durationIssue ?? (images.length > item.maxImages ? `最多支持 ${item.maxImages} 张替换素材` : null);
                return { value: keyForModel(item), label: `${item.label} · ${item.providerName}`,
                  description: issue ?? item.modelName, disabled: issue !== null };
              })} onChange={value => {
                const next = modelOptions.find(item => keyForModel(item) === value);
                if (!next) return;
                change({ modelSelection: next.selection, parameterValues: { resolution: next.resolutions.includes(resolution)
                  ? resolution : next.defaultResolution } });
              }} />
              <span>分辨率</span>
              <CanvasSelect ariaLabel="分辨率" value={resolution} disabled={!model}
                options={(model?.resolutions ?? []).map(value => ({ value, label: value.toUpperCase() }))}
                onChange={value => change({ parameterValues: { ...node.config.parameterValues, resolution: value } })} />
            </>}
          </> : <>
            <img key={HELP[helpStep].image} className="canvas-video-switch__example"
              src={`/video-switch-guide/${HELP[helpStep].image}`} alt="" />
            <div className="canvas-video-switch__guide-copy" aria-live="polite">
              <strong>{VIDEO_SWITCH_MODES[helpStep].label}</strong>
              <p>{HELP[helpStep].description}</p>
            </div>
            <div className="canvas-video-switch__help-actions">
              <span>{helpStep + 1} / 2</span>
              <div>
                {helpStep === 1 ? <button type="button" onClick={event => {
                  const advance = event.currentTarget.nextElementSibling;
                  if (advance instanceof HTMLButtonElement) advance.focus();
                  setHelpStep(0);
                }}>上一步</button> : null}
                <button key="advance" type="button" onClick={() => {
                  if (helpStep === 0) setHelpStep(1);
                  else { close(); help.current?.focus({ preventScroll: true }); }
                }}>{helpStep === 0 ? "下一步" : "知道了"}</button>
              </div>
            </div>
          </>}
          </FloatingLayerParentContext.Provider>
        </div>, document.body,
      ) : null}
    </div>
  );
}
