import { appDataDir, join } from "@tauri-apps/api/path";
import { mkdir, remove, writeFile } from "@tauri-apps/plugin-fs";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ArrowCounterClockwise } from "@phosphor-icons/react/ArrowCounterClockwise";
import { ArrowUp } from "@phosphor-icons/react/ArrowUp";
import { Plus } from "@phosphor-icons/react/Plus";
import { Sun } from "@phosphor-icons/react/Sun";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import presetImages from "../../assets/relight/presets.webp";
import sunsetReference from "../../assets/relight/sunset.webp";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { placeTooltip } from "../../components/floatingLayer";
import {
  backendErrorMessage, frontendLog, inferMediaKindFromName, isDesktopRuntime, localBase64AssetClient,
  pickLocalMediaFiles, toMediaSrc, type ProviderCatalogEntry,
} from "../../lib/backend";
import {
  DEFAULT_RELIGHT_SETTINGS, RELIGHT_BRIGHTNESSES, RELIGHT_DIRECTION_BUTTONS, RELIGHT_PRESETS, hasRelightChanges,
  isRearLight, lightDirectionLabel, nearestRelightBrightness, readRelightSettings,
  type ImageRelightDraft, type ImageRelightIntent, type RelightBrightness, type RelightSettings,
} from "../../lib/imageRelight";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import { decodeMediaReferenceTarget, sameMediaSourceIdentity } from "../../lib/promptReferenceTarget";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { useCanvasCommands, useCanvasStore } from "../canvas/canvasStore";
import { CanvasRelightColor } from "./CanvasRelightColor";
import { CanvasRelightScene } from "./CanvasRelightScene";
import { findCanvasLocalEditSource, type CanvasLocalEditSource } from "./canvasDerivedImage";
import { nativeDropClientPoint } from "./canvasExternalMediaDrop";
import type { CanvasFeatureMediaSession } from "./CanvasFeatureMediaEditor";
import { elementSourceIdentity } from "./imageElementEdit";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { isImageGenerationModel, type NodeModelSelection } from "./workspaceModel";
import "./CanvasRelightEditor.css";

export interface RelightRequest {
  readonly intent: ImageRelightIntent;
  readonly selection: NodeModelSelection;
  readonly aspectRatio: number;
  readonly signal: AbortSignal;
}

export type StartRelight = (key: string, source: CanvasLocalEditSource, request: RelightRequest) => Promise<void>;

const SMART_MODE_KEY = "infinite-canvas:relight-smart-mode";
const PANEL_TOP = 52;
const BOTTOM_CLEARANCE = 64;

function defaultSmartMode() {
  try { return localStorage.getItem(SMART_MODE_KEY) === "1"; } catch { return false; }
}

function matchesSource(saved: string, source: CanvasFeatureMediaSession["source"], identity: string) {
  if (saved === identity) return true;
  if (!("target" in source)) return false;
  try {
    const target = decodeMediaReferenceTarget(JSON.parse(saved));
    return target != null && sameMediaSourceIdentity(source.target, target);
  } catch {
    return false;
  }
}

async function importReferenceBlob(blob: Blob, name: string) {
  const extension = /\.([a-z0-9]{1,8})$/i.exec(name)?.[1];
  if (!extension) throw new Error("打光参考图需要带有图片扩展名。");
  const image = await createImageBitmap(blob);
  image.close();
  const directory = await join(await appDataDir(), "canvas-relight-imports");
  await mkdir(directory, { recursive: true });
  const path = await join(directory, `${crypto.randomUUID()}.${extension.toLowerCase()}`);
  try {
    await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
    return await localBase64AssetClient.importAsset({ localPath: path, name });
  } finally {
    await remove(path).catch(() => {});
  }
}

function Help({ label, text }: { readonly label: string; readonly text: string }) {
  return <span className="canvas-relight-help" tabIndex={0} aria-label={label + "说明"} data-tooltip={text}>?</span>;
}

function LightSwitch({ label, checked, disabled, onChange }: {
  readonly label: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
    className="canvas-relight-switch" onClick={() => onChange(!checked)}><i /></button>;
}

function BrightnessControl({ value, disabled, onChange }: {
  readonly value: RelightBrightness | undefined;
  readonly disabled: boolean;
  readonly onChange: (value: RelightBrightness) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const brightness = value ?? 50;
  const index = RELIGHT_BRIGHTNESSES.indexOf(nearestRelightBrightness(brightness));
  const commit = () => {
    if (draft != null && draft.trim() && Number.isFinite(Number(draft))) onChange(nearestRelightBrightness(Number(draft)));
    setDraft(null);
  };
  return <div className="canvas-relight-brightness">
    <span>亮度</span>
    <Help label="亮度" text="调节画面整体亮度，共五档。默认亮度不会覆盖原图曝光。" />
    <input type="range" aria-label="亮度" aria-valuetext={brightness + "%"} disabled={disabled}
      min={0} max={RELIGHT_BRIGHTNESSES.length - 1} step={1} value={index}
      style={{ "--relight-fill": index / (RELIGHT_BRIGHTNESSES.length - 1) * 100 + "%" } as CSSProperties}
      onPointerDown={() => { if (value == null) onChange(brightness); }}
      onChange={event => {
        const next = RELIGHT_BRIGHTNESSES[event.currentTarget.valueAsNumber];
        if (next != null) onChange(next);
      }} />
    <label className="canvas-relight-brightness__value" data-unset={value == null}>
      <Sun size={14} aria-hidden="true" />
      <input type="number" min={10} max={100} aria-label="亮度百分比" value={draft ?? brightness} disabled={disabled}
        onChange={event => setDraft(event.currentTarget.value)} onBlur={commit}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            commit();
          } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            const next = RELIGHT_BRIGHTNESSES[index + (event.key === "ArrowUp" ? 1 : -1)];
            if (next != null) onChange(next);
            setDraft(null);
          }
        }} />
      <span>%</span>
    </label>
  </div>;
}

export function CanvasRelightEditor({ session, providers, defaultSelection, onStart, onClose }: {
  readonly session: CanvasFeatureMediaSession;
  readonly providers: readonly ProviderCatalogEntry[];
  readonly defaultSelection: NodeModelSelection;
  readonly onStart: StartRelight;
  readonly onClose: () => void;
}) {
  const store = useCanvasStore();
  const commands = useCanvasCommands();
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const referenceArea = useRef<HTMLDivElement>(null);
  const nativeReferenceDrop = useRef<(paths: readonly string[]) => void>(() => {});
  const submission = useRef<AbortController | null>(null);
  const importing = useRef<AbortController | null>(null);
  const identity = "target" in session.source ? JSON.stringify(session.source.target) : elementSourceIdentity(session.source);
  const [draft, setDraft] = useState<ImageRelightDraft>(() => {
    const node = store.getState().nodesById[session.nodeKey];
    const previous = node && (node.type === "asset" || node.type === "gen" || node.type === "output")
      ? node.data.relightDraft : undefined;
    if (previous && matchesSource(previous.sourceIdentity, session.source, identity)) {
      return { ...previous, sourceIdentity: identity, settings: readRelightSettings(previous.settings) };
    }
    const frozen = node?.type === "gen" && node.data.kind === "image" ? node.data.config.relight : undefined;
    return { sourceIdentity: identity, settings: readRelightSettings(frozen?.settings), reference: frozen?.reference,
      smartMode: frozen ? !!(frozen.settings.prompt || frozen.reference) : defaultSmartMode() };
  });
  const [media, setMedia] = useState<{ source: CanvasLocalEditSource; image: HTMLImageElement; ratio: number } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [referencePreview, setReferencePreview] = useState<{ assetId: string; src?: string; error?: string } | null>(null);
  const [referenceLoading, setReferenceLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const currentSource = useSyncExternalStore(store.subscribe, () => media
    ? !!findCanvasLocalEditSource(store, session.nodeKey, media.source)
    : !!store.getState().nodesById[session.nodeKey]);
  const { reference, settings, smartMode } = draft;
  const referenceId = reference?.assetId;
  const preview = referencePreview?.assetId === referenceId ? referencePreview : null;
  const available = providers.filter(({ provider }) => provider.enabled && !provider.paused)
    .flatMap(({ provider, models }) => models
      .filter(model => isImageGenerationModel(model) && model.operations.includes("image_to_image"))
      .map(model => ({ provider, model })));
  const selected = available.find(({ provider, model }) => provider.id === defaultSelection.providerId
    && model.definitionId === defaultSelection.modelDefinitionId) ?? available[0];
  const disabled = !media || !currentSource || submitting || referenceLoading;
  const ready = !disabled && !!selected && hasRelightChanges(draft) && (!reference || !!preview?.src);
  const message = !currentSource ? "原图已被替换或移除，请关闭后重新选择图片。"
    : mediaError ?? error ?? preview?.error ?? (!selected ? "请在全局设置中启用支持参考图的图片编辑模型。" : null);

  useEscapeHandler({ canHandle: () => !submission.current, handle: onClose });

  useEffect(() => {
    let active = true;
    let release: (() => Promise<void>) | undefined;
    void (async () => {
      let source: CanvasLocalEditSource;
      let src: string;
      if ("target" in session.source) {
        const local = await prepareCanvasMediaSource(session.source.target);
        if (!active) { await local.release(); return; }
        release = local.release;
        source = { ...session.source, finalPath: local.path };
        src = local.src;
      } else {
        if (!session.source.finalPath) throw new Error("原图尚未保存完成，请稍后重试。");
        source = session.source;
        src = toMediaSrc(session.source.finalPath);
      }
      src = toMediaProxyUrl(src) ?? src;
      const image = new Image();
      image.src = src;
      await image.decode();
      if (active) setMedia({ source, image, ratio: image.naturalWidth / image.naturalHeight });
    })().catch(failure => {
      if (active) setMediaError("无法读取原图。 " + backendErrorMessage(failure));
    });
    return () => {
      active = false;
      importing.current?.abort();
      submission.current?.abort();
      void release?.();
    };
  }, [session]);

  useEffect(() => {
    if (!referenceId) return;
    let active = true;
    void (async () => {
      const url = await localBase64AssetClient.refreshMedia({ assetId: referenceId, mediaType: "image" });
      const src = toMediaProxyUrl(url) ?? url;
      const image = new Image();
      image.src = src;
      await image.decode();
      if (active) setReferencePreview({ assetId: referenceId, src });
    })().catch(failure => {
      if (active) setReferencePreview({ assetId: referenceId, error: "无法读取打光参考图。 " + backendErrorMessage(failure) });
    });
    return () => { active = false; };
  }, [referenceId]);

  useLayoutEffect(() => {
    const layer = panel.current;
    if (!layer) return;
    const previous = document.activeElement;
    const locate = () => {
      const node = document.querySelector<HTMLElement>(`.react-flow__node[data-id="${CSS.escape(session.nodeKey)}"]`);
      const anchor = node?.querySelector<HTMLElement>(".canvas-asset-node__visual, .canvas-node-preview__media, .canvas-node-preview__visual") ?? node;
      const rect = anchor?.getBoundingClientRect();
      const { width, height } = layer.getBoundingClientRect();
      const pos = anchor && rect?.width && rect.height
        ? placeTooltip(anchor, { anchorRect: rect, measuredWidth: width, measuredHeight: height, gap: 8 })
        : { left: (document.documentElement.clientWidth - width) / 2, top: (innerHeight - height) / 2 };
      const top = Math.max(PANEL_TOP, Math.min(pos.top, innerHeight - height - BOTTOM_CLEARANCE));
      layer.style.transform = `translate3d(${pos.left}px, ${top}px, 0)`;
    };
    locate();
    layer.focus({ preventScroll: true });
    const observer = new ResizeObserver(locate);
    observer.observe(layer);
    const timer = window.setInterval(locate, 100);
    window.addEventListener("resize", locate);
    return () => {
      observer.disconnect();
      window.clearInterval(timer);
      window.removeEventListener("resize", locate);
      if (previous instanceof HTMLElement && previous.isConnected
        && (document.activeElement === document.body || layer.contains(document.activeElement))) previous.focus({ preventScroll: true });
    };
  }, [session.nodeKey]);

  useEffect(() => {
    const outside = (event: globalThis.PointerEvent) => {
      if (!(event.target instanceof Element) || panel.current?.contains(event.target)
        || event.target.closest(".canvas-relight-color-popover") || submission.current) return;
      onClose();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);

  useLayoutEffect(() => {
    nativeReferenceDrop.current = paths => {
      if (disabled) return;
      const path = paths.find(item => inferMediaKindFromName(item) === "image");
      if (path) void importReference(() => localBase64AssetClient.importAsset({ localPath: path }));
      else setError("请拖入一张可读取的图片作为打光参考图。");
    };
  });

  useEffect(() => {
    if (!smartMode || !isDesktopRuntime()) return;
    let disposed = false;
    let stop: (() => void) | undefined;
    void getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (disposed) return;
      if (payload.type === "leave") {
        setDragOver(false);
        return;
      }
      const point = nativeDropClientPoint(payload.position, window.devicePixelRatio);
      const inside = !!referenceArea.current?.contains(document.elementFromPoint(point.x, point.y));
      setDragOver(inside && payload.type !== "drop");
      if (inside && payload.type === "drop") nativeReferenceDrop.current(payload.paths);
    }).then(unlisten => {
      if (disposed) unlisten();
      else stop = unlisten;
    }).catch(failure => frontendLog("warn", "打光参考图拖放不可用。 " + backendErrorMessage(failure)));
    return () => {
      disposed = true;
      stop?.();
      setDragOver(false);
    };
  }, [smartMode]);

  function apply(intent: ImageRelightIntent, smart = smartMode) {
    const next = { ...intent, smartMode: smart, sourceIdentity: identity };
    setDraft(next);
    setError(null);
    const live = media && findCanvasLocalEditSource(store, session.nodeKey, media.source);
    if (!live) return;
    const { owner } = live;
    commands.runWithCoalescedHistory(() => {
      if (owner.type === "asset") commands.patchNode("asset", owner.data.key, node => ({ ...node, relightDraft: next }));
      if (owner.type === "gen") commands.patchNode("gen", owner.data.key, node => ({ ...node, relightDraft: next }));
      if (owner.type === "output") commands.patchNode("output", owner.data.key, node => ({ ...node, relightDraft: next }));
    });
  }

  function update(patch: Partial<RelightSettings>) {
    apply({ settings: { ...settings, ...patch }, reference });
  }

  async function importReference(load: (signal: AbortSignal) => Promise<Awaited<ReturnType<typeof localBase64AssetClient.importAsset>> | null>,
    nextSettings: RelightSettings = settings) {
    if (disabled || importing.current || submission.current) return;
    const controller = new AbortController();
    importing.current = controller;
    setError(null);
    setReferenceLoading(true);
    try {
      const asset = await load(controller.signal);
      controller.signal.throwIfAborted();
      if (!asset) return;
      if (asset.mediaType !== "image") throw new Error("请选择可读取的图片文件。");
      apply({ settings: nextSettings, reference: { assetId: asset.id, name: asset.name } });
    } catch (failure) {
      if (!controller.signal.aborted) setError("无法导入打光参考图。 " + backendErrorMessage(failure));
    } finally {
      importing.current = null;
      if (!controller.signal.aborted) setReferenceLoading(false);
    }
  }

  async function submit() {
    if (!ready || !media || !selected || submission.current || importing.current) return;
    const controller = new AbortController();
    submission.current = controller;
    setSubmitting(true);
    setError(null);
    try {
      await onStart(session.nodeKey, media.source, {
        intent: { settings, reference }, aspectRatio: media.ratio, signal: controller.signal,
        selection: { providerId: selected.provider.id, modelDefinitionId: selected.model.definitionId },
      });
      if (!controller.signal.aborted) onClose();
    } catch (failure) {
      if (!controller.signal.aborted) setError(backendErrorMessage(failure));
    } finally {
      submission.current = null;
      if (!controller.signal.aborted) setSubmitting(false);
    }
  }

  return createPortal(
    <section ref={panel} className="canvas-relight-editor nodrag nopan" data-smart={smartMode} role="dialog"
      aria-labelledby={id} tabIndex={-1} onPointerDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
      onWheel={event => event.stopPropagation()}
      onKeyDown={event => { if (event.key !== "Escape") event.stopPropagation(); }}>
      <header>
        <h2 id={id}>打光效果</h2>
        <button type="button" aria-label="关闭打光" disabled={submitting} onClick={onClose}>
          <LibTVMediaIcon name="close" size={14} />
        </button>
      </header>
      <div className="canvas-relight-editor__body">
        <CanvasRelightScene image={media?.image} settings={settings} disabled={disabled}
          onDirection={direction => update({ direction, rimDirection: isRearLight(direction) ? undefined : settings.rimDirection })}
          onRimDirection={rimDirection => update({ rimDirection })} />
        <div className="canvas-relight-controls">
          <div className="canvas-relight-controls__title"><strong>全局</strong>
            <span>智能模式</span>
            <LightSwitch label="智能模式" checked={smartMode} disabled={disabled} onChange={checked => {
              try { localStorage.setItem(SMART_MODE_KEY, checked ? "1" : "0"); } catch { /* Storage can be disabled. */ }
              apply(draft, checked);
            }} />
          </div>
          <BrightnessControl value={settings.brightness} disabled={disabled} onChange={brightness => update({ brightness })} />
          <div className="canvas-relight-controls__color">
            <span>颜色</span>
            <Help label="颜色" text="为光源设置颜色。留空时保留原图的灯光色调。" />
            <CanvasRelightColor value={settings.color} disabled={disabled} onChange={color => update({ color })} />
          </div>
          <div className="canvas-relight-directions" role="group" aria-label="主光源">
            <span>主光源</span>
            <div>{RELIGHT_DIRECTION_BUTTONS.map(direction => (
              <button key={direction} type="button" aria-pressed={(settings.direction ?? "front") === direction} disabled={disabled}
                onClick={() => update({ direction, rimDirection: isRearLight(direction) ? undefined : settings.rimDirection })}>
                {lightDirectionLabel(direction)}
              </button>
            ))}</div>
          </div>
          <div className="canvas-relight-controls__rim"><span>轮廓光</span>
            <Help label="轮廓光" text="从主体背后添加光线，突出边缘。主光源位于后方时不可用。" />
            <LightSwitch label="轮廓光" checked={!!settings.rimDirection} disabled={disabled || isRearLight(settings.direction)}
              onChange={checked => update({ rimDirection: checked ? "back" : undefined })} />
          </div>
        </div>
        {smartMode ? <div className="canvas-relight-smart">
          <span>智能模式</span>
          <div className="canvas-relight-smart__input">
            <textarea value={settings.prompt} aria-label="打光描述" disabled={disabled} rows={3}
              placeholder="简单描述你想实现的打光效果，或者情绪风格"
              onChange={event => update({ prompt: event.currentTarget.value })} />
            <div ref={referenceArea} className="canvas-relight-reference" data-dragover={dragOver}
              onDragOver={event => {
                if (disabled || !event.dataTransfer.types.includes("Files")) return;
                event.preventDefault();
                event.stopPropagation();
                event.dataTransfer.dropEffect = "copy";
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)} onDrop={event => {
                event.preventDefault();
                event.stopPropagation();
                setDragOver(false);
                const file = event.dataTransfer.files[0];
                if (file) void importReference(() => importReferenceBlob(file, file.name));
              }}>
              <button type="button" aria-label={reference ? "更换打光参考图" : "添加打光参考图"} disabled={disabled}
                data-tooltip={reference?.name ?? "上传或拖入打光参考图"} onClick={() => void importReference(async signal => {
                  const [path] = await pickLocalMediaFiles(["image"], { multiple: false });
                  signal.throwIfAborted();
                  return path ? localBase64AssetClient.importAsset({ localPath: path }) : null;
                })}>
                {preview?.src ? <img src={preview.src} alt="" draggable={false} /> : <>
                  {referenceLoading ? <i className="canvas-relight-spinner" /> : <Plus size={16} aria-hidden="true" />}
                  <span>{referenceLoading ? "读取中" : "打光参考图"}</span>
                </>}
              </button>
              {reference ? <button type="button" className="canvas-relight-reference__remove" aria-label="移除打光参考图"
                disabled={disabled} onClick={() => apply({ settings })}><LibTVMediaIcon name="close" size={12} /></button> : null}
            </div>
          </div>
          <div className="canvas-relight-smart__presets">
            <span>预设</span>
            <div>{RELIGHT_PRESETS.map((preset, index) => (
              <button key={preset.name} type="button" disabled={disabled} data-tooltip={preset.name}
                style={{ backgroundImage: `url(${presetImages})`, backgroundPosition: `${index % 4 / 3 * 100}% ${index < 4 ? 0 : 100}%` }}
                onClick={() => {
                  const next = { ...DEFAULT_RELIGHT_SETTINGS, ...preset.settings };
                  if (preset.sunsetReference) {
                    void importReference(async signal => {
                      const response = await fetch(sunsetReference, { signal });
                      if (!response.ok) throw new Error("落日迷幻参考图无法读取。");
                      return importReferenceBlob(await response.blob(), "落日迷幻.webp");
                    }, next);
                  } else apply({ settings: next });
                }}>
                <span>{preset.name}</span>
              </button>
            ))}</div>
          </div>
        </div> : null}
      </div>
      {message ? <p className="canvas-relight-editor__message" role="alert">{message}</p>
        : !media ? <p className="canvas-relight-editor__message" role="status">正在读取原图…</p> : null}
      <footer>
        <button type="button" className="canvas-relight-reset" disabled={disabled}
          onClick={() => apply({ settings: DEFAULT_RELIGHT_SETTINGS })}>
          <ArrowCounterClockwise size={16} aria-hidden="true" />重置参数
        </button>
        <span className="canvas-relight-cost" tabIndex={selected ? 0 : undefined} aria-label="供应商计费" data-tooltip={selected
          ? `${selected.provider.displayName} · ${selected.model.displayName}，按供应商实际计费` : undefined}>
          <LibTVMediaIcon name="icon-lightning-filled" size={14} />—
        </span>
        <button type="button" className="canvas-relight-submit" aria-label={submitting ? "正在提交打光" : "生成打光图片"}
          disabled={!ready} onClick={() => void submit()}>
          {submitting ? <i className="canvas-relight-spinner" /> : <ArrowUp size={20} weight="bold" aria-hidden="true" />}
        </button>
      </footer>
    </section>, document.body,
  );
}
