import { useCallback, useEffect, useId, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "./escapeArbiter";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../features/create/useFloatingLayerAnchor";
import {
  extractFileExtension,
  IMAGE_EXPORT_FORMATS,
  normalizeImageSourceFormat,
  VIDEO_GIF_PRESETS,
  type GifExportOptions,
  type MediaExportSelection,
} from "../lib/mediaExport";
import "./MediaExportMenu.css";

const CUSTOM_GIF_STORAGE_KEY = "infinite-canvas:custom-gif-export-prefs.v1";
const WIDTH_PRESETS = [320, 480, 640, 720] as const;
const FPS_PRESETS = [10, 12, 15, 20, 24] as const;

interface StoredCustomGifPrefs {
  readonly widthMode: "limit" | "original";
  readonly maxWidth: number;
  readonly fps: number;
}

function readCustomGifPrefs(): StoredCustomGifPrefs {
  try {
    const raw = window.localStorage.getItem(CUSTOM_GIF_STORAGE_KEY);
    if (!raw) return { widthMode: "limit", maxWidth: 480, fps: 15 };
    const parsed = JSON.parse(raw) as Partial<StoredCustomGifPrefs>;
    const maxWidth =
      typeof parsed.maxWidth === "number" && Number.isFinite(parsed.maxWidth)
        ? Math.max(120, Math.min(1920, Math.round(parsed.maxWidth)))
        : 480;
    const fps =
      typeof parsed.fps === "number" && Number.isFinite(parsed.fps)
        ? Math.max(1, Math.min(30, Math.round(parsed.fps)))
        : 15;
    const widthMode = parsed.widthMode === "original" ? "original" : "limit";
    return { widthMode, maxWidth, fps };
  } catch {
    return { widthMode: "limit", maxWidth: 480, fps: 15 };
  }
}

function writeCustomGifPrefs(prefs: StoredCustomGifPrefs): void {
  try {
    window.localStorage.setItem(CUSTOM_GIF_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 隐私模式或存储满时静默忽略。
  }
}

export interface MediaExportMenuLayerProps {
  readonly open: boolean;
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly mediaKind: "image" | "video";
  readonly sourcePath?: string | null | undefined;
  readonly variant?: "canvas" | "create" | undefined;
  readonly align?: "start" | "end" | undefined;
  readonly preferAbove?: boolean | undefined;
  readonly followAnchor?: boolean | undefined;
  readonly onSelect: (selection: MediaExportSelection) => void;
  readonly onClose: () => void;
}

export function MediaExportMenuLayer({
  open,
  anchorRef,
  mediaKind,
  sourcePath,
  variant = "canvas",
  align = "end",
  preferAbove = false,
  followAnchor = true,
  onSelect,
  onClose,
}: MediaExportMenuLayerProps) {
  const menuId = useId();
  const [customOpen, setCustomOpen] = useState(false);
  const [prefs, setPrefs] = useState<StoredCustomGifPrefs>(readCustomGifPrefs);
  const [widthInput, setWidthInput] = useState(() => String(prefs.maxWidth));
  const [fpsInput, setFpsInput] = useState(() => String(prefs.fps));
  const [validationError, setValidationError] = useState<string | null>(null);

  const { ref: layerRef, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open,
    anchorRef,
    minWidth: customOpen ? 256 : mediaKind === "video" ? 228 : 172,
    maxWidth: customOpen ? 280 : 256,
    maxHeight: 360,
    preferAbove,
    align,
    gap: 6,
    followAnchor,
  });

  const handleClose = useCallback(() => {
    setCustomOpen(false);
    setValidationError(null);
    onClose();
  }, [onClose]);

  useDismissOnOutside(open, layerRef, anchorRef, handleClose, layerId);
  useEscapeHandler(
    {
      canHandle: () => open,
      handle: () => {
        if (customOpen) {
          setCustomOpen(false);
          setValidationError(null);
          return;
        }
        handleClose();
        anchorRef.current?.focus({ preventScroll: true });
      },
    },
    open,
  );

  useEffect(() => {
    if (!open) {
      setCustomOpen(false);
      setValidationError(null);
      return;
    }
    const stored = readCustomGifPrefs();
    setPrefs(stored);
    setWidthInput(String(stored.maxWidth));
    setFpsInput(String(stored.fps));
    const timer = window.requestAnimationFrame(() => {
      layerRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({
        preventScroll: true,
      });
    });
    return () => window.cancelAnimationFrame(timer);
  }, [open, layerRef]);

  const selectAndClose = (selection: MediaExportSelection) => {
    handleClose();
    onSelect(selection);
  };

  const handleCustomSubmit = () => {
    const parsedFps = Number(fpsInput.trim());
    if (!Number.isInteger(parsedFps) || parsedFps < 1 || parsedFps > 30) {
      setValidationError("帧率请输入 1–30 之间的整数。");
      return;
    }
    let parsedWidth = prefs.maxWidth;
    if (prefs.widthMode === "limit") {
      parsedWidth = Number(widthInput.trim());
      if (!Number.isInteger(parsedWidth) || parsedWidth < 120 || parsedWidth > 1920) {
        setValidationError("最大宽度请输入 120–1920 之间的整数。");
        return;
      }
    }
    const nextPrefs: StoredCustomGifPrefs = {
      widthMode: prefs.widthMode,
      maxWidth: parsedWidth,
      fps: parsedFps,
    };
    setPrefs(nextPrefs);
    writeCustomGifPrefs(nextPrefs);
    setValidationError(null);
    const gifOptions: GifExportOptions =
      nextPrefs.widthMode === "original"
        ? { fps: nextPrefs.fps }
        : { fps: nextPrefs.fps, maxWidth: nextPrefs.maxWidth };
    selectAndClose({ format: "gif", gifOptions });
  };

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (customOpen || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>("button.media-export-menu__item:not(:disabled)"),
    ];
    if (!buttons.length) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : current < 0
            ? event.key === "ArrowUp"
              ? buttons.length - 1
              : 0
            : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    event.preventDefault();
    event.stopPropagation();
    buttons[next]?.focus();
  };

  if (!open) return null;

  const sourceExt = sourcePath ? extractFileExtension(sourcePath) : "";
  const sourceImageFormat = sourcePath ? normalizeImageSourceFormat(sourcePath) : "original";
  const showOriginalImageItem =
    mediaKind === "image" && Boolean(sourceExt) && sourceImageFormat === "original";
  const videoExtLabel = (sourceExt || "mp4").toUpperCase();

  return createPortal(
    <div
      ref={layerRef}
      id={menuId}
      role={customOpen ? "dialog" : "menu"}
      aria-label={mediaKind === "image" ? "选择图片下载格式" : "选择视频下载或 GIF 导出格式"}
      data-media-export-menu="true"
      className={`media-export-menu media-export-menu--${variant} nodrag nopan nowheel`}
      onPointerDown={(event) => event.stopPropagation()}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={handleMenuKeyDown}
    >
      {mediaKind === "image" ? (
        <>
          <div className="media-export-menu__header">选择下载格式</div>
          {showOriginalImageItem ? (
            <button
              type="button"
              role="menuitem"
              className="media-export-menu__item"
              onClick={() => selectAndClose({ format: "original" })}
            >
              <span className="media-export-menu__label">下载原图</span>
              <span className="media-export-menu__badge">{sourceExt.toUpperCase()}</span>
            </button>
          ) : null}
          {IMAGE_EXPORT_FORMATS.map((entry) => (
            <button
              key={entry.format}
              type="button"
              role="menuitem"
              className="media-export-menu__item"
              onClick={() => selectAndClose({ format: entry.format })}
            >
              <span className="media-export-menu__label">{entry.label}</span>
              <span className="media-export-menu__badge">
                {sourceImageFormat === entry.format ? "原格式" : `.${entry.extension}`}
              </span>
            </button>
          ))}
        </>
      ) : customOpen ? (
        <div className="media-export-menu__custom">
          <div className="media-export-menu__custom-head">
            <button
              type="button"
              className="media-export-menu__back"
              onClick={() => {
                setCustomOpen(false);
                setValidationError(null);
              }}
            >
              ← 返回
            </button>
            <span className="media-export-menu__custom-title">自定义 GIF 参数</span>
          </div>

          <div className="media-export-menu__field">
            <div className="media-export-menu__field-row">
              <label htmlFor={`${menuId}-width`}>最大宽度 (px)</label>
              <button
                type="button"
                className={`media-export-menu__pill${prefs.widthMode === "original" ? " is-active" : ""}`}
                onClick={() => {
                  setValidationError(null);
                  setPrefs((current) => ({
                    ...current,
                    widthMode: current.widthMode === "original" ? "limit" : "original",
                  }));
                }}
              >
                保持原宽
              </button>
            </div>
            <div className="media-export-menu__pills">
              {WIDTH_PRESETS.map((width) => (
                <button
                  key={width}
                  type="button"
                  className={`media-export-menu__pill${
                    prefs.widthMode === "limit" && Number(widthInput) === width ? " is-active" : ""
                  }`}
                  onClick={() => {
                    setValidationError(null);
                    setPrefs((current) => ({ ...current, widthMode: "limit", maxWidth: width }));
                    setWidthInput(String(width));
                  }}
                >
                  {width}
                </button>
              ))}
            </div>
            {prefs.widthMode === "limit" ? (
              <input
                id={`${menuId}-width`}
                type="number"
                min={120}
                max={1920}
                step={10}
                className="media-export-menu__input"
                value={widthInput}
                onChange={(event) => {
                  setValidationError(null);
                  setWidthInput(event.currentTarget.value);
                }}
              />
            ) : (
              <div className="media-export-menu__note">不缩小尺寸（超宽视频自动封顶 1920px）</div>
            )}
          </div>

          <div className="media-export-menu__field">
            <label htmlFor={`${menuId}-fps`}>帧率 (FPS)</label>
            <div className="media-export-menu__pills">
              {FPS_PRESETS.map((fps) => (
                <button
                  key={fps}
                  type="button"
                  className={`media-export-menu__pill${Number(fpsInput) === fps ? " is-active" : ""}`}
                  onClick={() => {
                    setValidationError(null);
                    setPrefs((current) => ({ ...current, fps }));
                    setFpsInput(String(fps));
                  }}
                >
                  {fps}
                </button>
              ))}
            </div>
            <input
              id={`${menuId}-fps`}
              type="number"
              min={1}
              max={30}
              step={1}
              className="media-export-menu__input"
              value={fpsInput}
              onChange={(event) => {
                setValidationError(null);
                setFpsInput(event.currentTarget.value);
              }}
            />
          </div>

          {validationError ? (
            <div className="media-export-menu__error" role="alert">
              {validationError}
            </div>
          ) : null}

          <button
            type="button"
            className="media-export-menu__submit"
            onClick={handleCustomSubmit}
          >
            选择位置并导出 GIF
          </button>
        </div>
      ) : (
        <>
          <div className="media-export-menu__header">视频下载 / 导出</div>
          <button
            type="button"
            role="menuitem"
            className="media-export-menu__item"
            onClick={() => selectAndClose({ format: "original" })}
          >
            <span className="media-export-menu__label">下载原视频</span>
            <span className="media-export-menu__badge">{videoExtLabel}</span>
          </button>
          <div className="media-export-menu__divider" role="separator" />
          {VIDEO_GIF_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              role="menuitem"
              className="media-export-menu__item"
              onClick={() => selectAndClose({ format: "gif", gifOptions: preset.options })}
            >
              <span className="media-export-menu__label">{preset.label}</span>
              <span className="media-export-menu__badge">{preset.detail}</span>
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            className="media-export-menu__item"
            onClick={() => {
              setValidationError(null);
              setCustomOpen(true);
            }}
          >
            <span className="media-export-menu__label">自定义 GIF 参数…</span>
            <span className="media-export-menu__badge">宽度 / FPS</span>
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
