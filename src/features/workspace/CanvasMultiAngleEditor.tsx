import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { placeTooltip } from "../../components/floatingLayer";
import { backendErrorMessage, toMediaSrc, type ProviderCatalogEntry } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { decodeMediaReferenceTarget, sameMediaSourceIdentity } from "../../lib/promptReferenceTarget";
import {
  DEFAULT_MULTI_ANGLE, MULTI_ANGLE_PRESETS, multiAnglePreset, multiAngleSubmissionTilt,
  multiAngleTilt, readMultiAngleSettings, type MultiAngleSettings,
} from "../../lib/multiAngle";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { CanvasMultiAngleScene, type MultiAngleOrientation } from "./CanvasMultiAngleScene";
import { findCanvasLocalEditSource, type CanvasLocalEditSource } from "./canvasDerivedImage";
import { elementSourceIdentity } from "./imageElementEdit";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { CanvasFeatureMediaSession } from "./CanvasFeatureMediaEditor";
import { isImageGenerationModel, type NodeModelSelection } from "./workspaceModel";
import "./CanvasMultiAngleEditor.css";

export interface MultiAngleRequest {
  readonly settings: MultiAngleSettings;
  readonly selection: NodeModelSelection;
  readonly aspectRatio: number;
  readonly signal: AbortSignal;
}

export type StartMultiAngle = (key: string, source: CanvasLocalEditSource, request: MultiAngleRequest) => Promise<void>;

const PANEL_TOP = 52;
const PANEL_BOTTOM_CLEARANCE = 72;

function matchesSavedAngleSource(saved: string, source: CanvasFeatureMediaSession["source"], identity: string): boolean {
  if (saved === identity) return true;
  if (!("target" in source)) return false;
  try {
    const target = decodeMediaReferenceTarget(JSON.parse(saved));
    return target != null && sameMediaSourceIdentity(source.target, target);
  } catch {
    return false;
  }
}

export function CanvasMultiAngleEditor({ session, providers, defaultSelection, onStart, onClose }: {
  readonly session: CanvasFeatureMediaSession;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly defaultSelection: NodeModelSelection;
  readonly onStart: StartMultiAngle;
  readonly onClose: () => void;
}) {
  const store = useCanvasStore();
  const commands = useCanvasCommands();
  const titleId = useId();
  const identity = "target" in session.source ? JSON.stringify(session.source.target) : elementSourceIdentity(session.source);
  const [settings, setSettings] = useState(() => {
    const entry = store.getState().nodesById[session.nodeKey];
    const saved = entry && (entry.type === "asset" || entry.type === "gen" || entry.type === "output")
      ? entry.data.multiAngleDraft : undefined;
    return readMultiAngleSettings(saved && matchesSavedAngleSource(saved.sourceIdentity, session.source, identity) ? saved.settings : undefined);
  });
  const [preset, setPreset] = useState(() => multiAnglePreset(settings));
  const [preview, setPreview] = useState<MultiAngleOrientation | null>(null);
  const [media, setMedia] = useState<{ source: CanvasLocalEditSource; src: string; ratio: number } | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const abort = useRef<AbortController | null>(null);
  const currentSource = useSyncExternalStore(store.subscribe, () => media
    ? !!findCanvasLocalEditSource(store, session.nodeKey, media.source)
    : !!store.getState().nodesById[session.nodeKey]);
  const available = providers.filter(({ provider }) => provider.enabled && !provider.paused)
    .flatMap(({ provider, models }) => models
      .filter(model => isImageGenerationModel(model) && model.operations.includes("image_to_image"))
      .map(model => ({ provider, model })));
  const selected = available.find(item => item.provider.id === defaultSelection.providerId
    && item.model.definitionId === defaultSelection.modelDefinitionId) ?? available[0];
  const disabled = submitting || !media || !currentSource;
  const close = () => { if (!busy.current) onClose(); };
  useEscapeHandler({ canHandle: () => !busy.current, handle: close });

  useEffect(() => {
    let alive = true;
    let release: (() => Promise<void>) | undefined;
    void (async () => {
      const source = session.source;
      let local: CanvasLocalEditSource;
      let src: string;
      if ("target" in source) {
        const prepared = await prepareCanvasMediaSource(source.target);
        if (!alive) { await prepared.release(); return; }
        release = prepared.release;
        local = { ...source, finalPath: prepared.path };
        src = prepared.src;
      } else {
        if (!source.finalPath) throw new Error("原图尚未保存完成，请稍后重试。");
        local = source;
        src = toMediaSrc(source.finalPath);
      }
      const previewSrc = toMediaProxyUrl(src) ?? src;
      const image = new Image();
      image.src = previewSrc;
      await image.decode();
      if (alive) setMedia({ source: local, src: previewSrc, ratio: image.naturalWidth / image.naturalHeight });
    })().catch(failure => { if (alive) setReadError(backendErrorMessage(failure)); });
    return () => {
      alive = false;
      void release?.();
      abort.current?.abort();
    };
  }, [session]);

  useLayoutEffect(() => {
    const layer = panel.current;
    if (!layer) return;
    const locate = () => {
      const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(session.nodeKey)}"]`);
      const anchor = node?.querySelector<HTMLElement>(".canvas-asset-node__visual, .canvas-node-preview__media, .canvas-node-preview__visual") ?? node;
      const rect = anchor?.getBoundingClientRect();
      if (!anchor || !rect?.width || !rect.height) return;
      const { width, height } = layer.getBoundingClientRect();
      const position = placeTooltip(anchor, { anchorRect: rect, measuredWidth: width, measuredHeight: height, gap: 8 });
      const top = Math.max(PANEL_TOP, Math.min(position.top, window.innerHeight - height - PANEL_BOTTOM_CLEARANCE));
      layer.style.transform = `translate3d(${position.left}px, ${top}px, 0)`;
    };
    locate();
    const observer = new ResizeObserver(locate);
    observer.observe(layer);
    const timer = window.setInterval(locate, 100);
    window.addEventListener("resize", locate);
    return () => {
      observer.disconnect();
      window.clearInterval(timer);
      window.removeEventListener("resize", locate);
    };
  }, [session.nodeKey]);

  useLayoutEffect(() => {
    const layer = panel.current;
    const previous = document.activeElement;
    layer?.focus({ preventScroll: true });
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected
        && (document.activeElement === document.body || layer?.contains(document.activeElement))) {
        previous.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const outside = (event: globalThis.PointerEvent) => {
      if (event.target instanceof Node && !panel.current?.contains(event.target) && !busy.current) onClose();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);

  function update(next: MultiAngleSettings, nextPreset: string = preset) {
    setPreset(nextPreset);
    setSubmitError(null);
    setSettings(next);
    const entry = store.getState().nodesById[session.nodeKey];
    if (!media || !entry || !findCanvasLocalEditSource(store, session.nodeKey, media.source)) return;
    const draft = { sourceIdentity: identity, settings: next };
    if (entry.type === "asset") commands.patchNode("asset", entry.data.key, node => ({ ...node, multiAngleDraft: draft }));
    if (entry.type === "gen") commands.patchNode("gen", entry.data.key, node => ({ ...node, multiAngleDraft: draft }));
    if (entry.type === "output") commands.patchNode("output", entry.data.key, node => ({ ...node, multiAngleDraft: draft }));
  }

  async function submit() {
    if (busy.current || !media || !selected || preview) return;
    if (!findCanvasLocalEditSource(store, session.nodeKey, media.source)) return;
    busy.current = true;
    setSubmitting(true);
    setSubmitError(null);
    const controller = new AbortController();
    abort.current = controller;
    try {
      await onStart(session.nodeKey, media.source, {
        settings, aspectRatio: media.ratio, signal: controller.signal,
        selection: { providerId: selected.provider.id, modelDefinitionId: selected.model.definitionId },
      });
      if (!controller.signal.aborted) onClose();
    } catch (failure) {
      if (!controller.signal.aborted) setSubmitError(backendErrorMessage(failure));
    } finally {
      busy.current = false;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  const slider = (label: string, value: number, min: number, max: number, step: number,
    onChange: (value: number) => void, display: string, center = min, tooltip?: string) => {
    const percent = (value - min) / (max - min) * 100;
    const origin = (center - min) / (max - min) * 100;
    return <label className="canvas-angle-slider">
      <span>{label}</span>
      <input type="range" aria-label={label} aria-valuetext={tooltip ? `${display}，${tooltip}` : display} value={value} min={min} max={max} step={step}
        disabled={disabled || !!preview} onChange={event => onChange(event.currentTarget.valueAsNumber)}
        style={{ "--angle-fill-start": `${Math.min(percent, origin)}%`, "--angle-fill-end": `${Math.max(percent, origin)}%` } as CSSProperties} />
      <output data-tooltip={tooltip}>{display}</output>
    </label>;
  };

  const { rotation, tilt } = preview ?? settings;
  const pitch = multiAngleTilt(tilt);
  const appliedPitch = multiAngleSubmissionTilt(pitch);
  const zoom = settings.scale / 10;
  const error = !currentSource ? "原图已被替换或移除，请关闭后重新选择图片。"
    : readError ?? submitError ?? (!selected ? "请在全局设置中启用支持参考图的图片编辑模型。" : null);

  return createPortal(
    <div ref={panel} role="dialog" aria-labelledby={titleId} tabIndex={-1} className="canvas-angle-editor nodrag nopan"
      onPointerDown={event => event.stopPropagation()} onMouseDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }}>
      <header>
        <h2 id={titleId}>多角度编辑器</h2>
        <button type="button" aria-label="关闭多角度编辑器" disabled={submitting} onClick={close}>
          <LibTVMediaIcon name="close" size={14} />
        </button>
      </header>
      <div className="canvas-angle-presets" role="group" aria-label="视角预设">
        {MULTI_ANGLE_PRESETS.map(item => (
          <button key={item.key} type="button" disabled={disabled} aria-pressed={preset === item.key} onClick={() => {
            if (item.values) update({ ...DEFAULT_MULTI_ANGLE, ...item.values, promptEnabled: !!item.values.prompt }, item.key);
            else setPreset(item.key);
          }}>{item.label}</button>
        ))}
      </div>
      <div className="canvas-angle-body">
        {media ? <CanvasMultiAngleScene src={media.src} settings={settings} preview={preview} disabled={disabled}
          onPreview={setPreview} onChange={orientation => {
            if (orientation.rotation !== settings.rotation || orientation.tilt !== settings.tilt)
              update({ ...settings, ...orientation }, "custom");
          }} /> : <div className="canvas-angle-scene canvas-angle-loading" role="status">
          {readError ? "图片读取失败" : "正在读取原图…"}
        </div>}
        <div className="canvas-angle-controls">
          <div className="canvas-angle-sliders">
            {slider("水平环绕", rotation, 0, 345, 15, value => update({ ...settings, rotation: value }, "custom"), `${rotation}°`)}
            {slider("垂直俯仰", pitch, -90, 90, 15, value => update({ ...settings, tilt: value }, "custom"), `${pitch}°`, 0,
              pitch !== appliedPitch ? `生成时按 ${appliedPitch}° 处理` : undefined)}
            {slider("景别缩放", Math.round(zoom / 5) * 5, 0, 10, 5, value => update({ ...settings, scale: value * 10 }, "custom"),
              zoom <= 3 ? "全景" : zoom <= 6 ? "中景" : "特写", 5)}
          </div>
          <div className="canvas-angle-prompt">
            <div className="canvas-angle-prompt__switch">
              <span>提示词</span>
              <button type="button" role="switch" aria-label="启用多角度提示词" aria-checked={settings.promptEnabled}
                disabled={disabled} onClick={() => update({ ...settings, promptEnabled: !settings.promptEnabled })}><i /></button>
            </div>
            {settings.promptEnabled ? <div className="canvas-angle-prompt__box">
              <textarea aria-label="多角度提示词" placeholder="输入提示词..." rows={3} maxLength={4000} disabled={disabled}
                value={settings.prompt} onChange={event => update({ ...settings, prompt: event.currentTarget.value })} />
            </div> : null}
          </div>
        </div>
      </div>
      {error ? <p className="canvas-angle-error" role="alert">{error}</p> : null}
      <footer>
        <button type="button" className="canvas-angle-reset" disabled={disabled} onClick={() => update(DEFAULT_MULTI_ANGLE, "custom")}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <path d="M2 2v5h5M14 14V9H9M13.49 6.01A6 6 0 0 0 3.04 4.53L2 7M2.51 9.99a6 6 0 0 0 10.45 1.48L14 9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          重置参数
        </button>
        <span className="canvas-angle-cost"
          data-tooltip={selected ? `${selected.provider.displayName} · ${selected.model.displayName}，按供应商实际计费` : undefined}>
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="m9.7 1-7 8h4l-1 6 7-9h-4z" /></svg>—
        </span>
        <button type="button" className="canvas-angle-submit" aria-label={submitting ? "正在提交多角度生成" : "生成多角度图片"}
          disabled={disabled || !selected || !!preview} onClick={() => void submit()}>
          {submitting ? <span className="canvas-angle-spinner" aria-hidden="true" /> : (
            <svg width="16" height="16" viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
              <path d="M8.3.3a1 1 0 0 1 1.4 0l8 8a1 1 0 0 1-1.4 1.4L10 3.42V17a1 1 0 1 1-2 0V3.41l-6.3 6.3A1 1 0 0 1 .3 8.29z" />
            </svg>
          )}
        </button>
      </footer>
    </div>, document.body);
}
