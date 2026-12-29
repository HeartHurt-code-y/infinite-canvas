import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { toMediaSrc } from "../../lib/backend";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import { CanvasFeatureAssetPicker, type ListFeatureAssets, type VideoPromptLibrary } from "./CanvasFeatureAssetPicker";
import {
  CANVAS_FEATURE_GROUPS,
  CANVAS_FEATURE_ICON_FIT,
  canvasFeatureMediaType,
  resolveFeatureText,
  type CanvasFeatureAction,
  type CanvasFeatureTarget,
  type CanvasFeatureUtility,
  type FeatureCard,
  type FeatureLocalizedText,
} from "./canvasFeatureCatalog";
import { openRecentFeatureSession } from "./canvasFeatureRecentStore";
import { useRemoteFeatureCatalog } from "./canvasFeatureRemoteConfig";
import { animateDrawerPresence } from "./canvasRailHover";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { canvasRetakeSourceDuration } from "./CanvasVideoRetake";
import type { AssetItem } from "./workspaceModel";
import "./CanvasAllFeaturesDialog.css";

const DRAWER_WIDTH_KEY = "canvas-all-features-width";
const DEFAULT_RECENT_SCOPE = "default";
const DRAWER_WIDTHS = [320, 420, 540] as const;
export const CANVAS_ALL_FEATURES_ID = "canvas-all-features-panel";

type Point = { readonly x: number; readonly y: number };

interface CatalogItem extends FeatureCard {
  readonly key: string;
  readonly group: string;
  readonly context: string;
  readonly searchLabels: readonly FeatureLocalizedText[];
}

function isVideoPromptReverse(action: CanvasFeatureAction | undefined) {
  return action?.kind === "reverse-prompt" && action.media === "video";
}

function buildSections(groups: readonly { readonly label: string; readonly cards: readonly FeatureCard[] }[]) {
  return groups.map(group => ({
    label: group.label,
    items: group.cards.map((card): CatalogItem => ({
      ...card,
      group: group.label,
      key: group.label + "/" + card.label,
      context: group.label,
      searchLabels: [group.label, card.label, ...(card.keywords ?? [])],
    })),
  }));
}

function featureLeaves(card: CatalogItem): readonly CatalogItem[] {
  if (!card.children) return [card];
  return card.children.map(child => ({
    ...child,
    icon: child.icon ?? card.icon,
    group: card.group,
    key: card.key + "/" + child.label,
    context: card.group + " · " + card.label,
    searchLabels: [card.group, card.label, ...(card.keywords ?? []), child.label, ...(child.keywords ?? [])],
  }));
}

const STATIC_SECTIONS = buildSections(CANVAS_FEATURE_GROUPS);
const STATIC_FEATURE_LEAVES = STATIC_SECTIONS.flatMap(section => section.items.flatMap(featureLeaves));
const STATIC_FEATURE_BY_KEY = new Map(STATIC_FEATURE_LEAVES.flatMap(item => [
  [item.key, item] as const,
  ...(item.recentLabels ?? []).map(label => [item.group + "/" + label, item] as const),
]));

function normalizeRecentKey(key: string): string | undefined {
  return STATIC_FEATURE_BY_KEY.get(key)?.key;
}

type FeatureSelection = CatalogItem & { action: CanvasFeatureAction };
type CatalogDrag = { readonly item: CatalogItem; readonly origin: Point; readonly pointerId: number; moved: boolean };
type DrawerWidth = (typeof DRAWER_WIDTHS)[number];

export function readCanvasFeatureWidth(): DrawerWidth {
  try {
    const saved = Number(localStorage.getItem(DRAWER_WIDTH_KEY));
    return DRAWER_WIDTHS.find(width => width === saved) ?? DRAWER_WIDTHS[0];
  } catch {
    return DRAWER_WIDTHS[0];
  }
}

const MEDIA_LABELS = { video: "视频", image: "图片", audio: "音频" } as const;

function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return !target.disabled && !target.readOnly;
  if (target instanceof HTMLInputElement) {
    const nonText = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);
    return !nonText.has(target.type) && !target.disabled && !target.readOnly;
  }
  return false;
}

function hasVisibleDialogOutside(container: HTMLElement | null): boolean {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).some(node => {
    if (container?.contains(node)) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  });
}

export function CanvasAllFeaturesDialog({ canvasId, catalogExpanded, pinned, transient = false, instantEnter = false,
  trigger = null, canDrop, width, focusOnOpen, selectedMedia, onExpandedChange, onPin, onResize, onDismiss,
  onClose, getTargets, onChoose, onChooseUtility, listAssets, onChooseAsset, onChooseFile, hasCloud, videoPromptLibrary }: {
  readonly canvasId: string;
  readonly catalogExpanded: boolean;
  readonly pinned: boolean;
  readonly transient?: boolean;
  readonly instantEnter?: boolean;
  readonly trigger?: HTMLButtonElement | null;
  readonly canDrop?: () => boolean;
  readonly width: DrawerWidth;
  readonly focusOnOpen: boolean;
  readonly selectedMedia: { readonly kind: AssetItem["kind"]; readonly key: string } | null;
  readonly onExpandedChange: (value: boolean) => void;
  readonly onPin: () => void;
  readonly onResize: (value: DrawerWidth) => void;
  readonly onDismiss?: () => void;
  readonly onClose: (restoreFocus?: boolean) => void;
  readonly getTargets: (action: CanvasFeatureAction) => readonly CanvasFeatureTarget[];
  readonly onChoose: (action: CanvasFeatureAction, targetKey: string, label: string) => boolean;
  readonly onChooseUtility: (utility: CanvasFeatureUtility, point?: Point) => boolean;
  readonly listAssets: ListFeatureAssets;
  readonly onChooseAsset: (action: CanvasFeatureAction, asset: AssetItem, label: string) => boolean;
  readonly onChooseFile: (kind: AssetItem["kind"], path: string | null, signal: AbortSignal) => Promise<AssetItem | null>;
  readonly hasCloud: boolean;
  readonly videoPromptLibrary: VideoPromptLibrary;
}) {
  const titleId = useId();
  const menuId = useId();
  const remoteCatalog = useRemoteFeatureCatalog();
  const sections = useMemo(() => buildSections(remoteCatalog.sections), [remoteCatalog.sections]);
  const leaves = useMemo(() => sections.flatMap(section => section.items.flatMap(featureLeaves)), [sections]);
  const featureByKey = useMemo(() => new Map(leaves.flatMap(item => [
    [item.key, item] as const,
    ...(item.recentLabels ?? []).map(label => [item.group + "/" + label, item] as const),
  ])), [leaves]);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const returnToCard = useRef<HTMLButtonElement | null>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const restoreExpandFocus = useRef(false);
  const restoreSearchFocus = useRef(false);
  const scrollBeforePick = useRef(0);
  const drag = useRef<CatalogDrag | null>(null);
  const dragPreviewRef = useRef<HTMLSpanElement>(null);
  const resize = useRef<{ readonly pointerId: number; readonly x: number; readonly initial: DrawerWidth; current: DrawerWidth } | null>(null);
  const suppressDragClick = useRef(false);
  const imeComposingRef = useRef(false);
  const hadInputFocusRef = useRef(false);
  const pendingHoverCloseRef = useRef(false);
  const pointerInsideDrawerRef = useRef(false);
  const hoverCloseTimerRef = useRef<number | undefined>(undefined);
  const recentSessionRef = useRef<ReturnType<typeof openRecentFeatureSession> | null>(null);
  const canDropRef = useRef(canDrop);
  canDropRef.current = canDrop;
  const dismissCallbackRef = useRef(onDismiss ?? (() => onClose(false)));
  dismissCallbackRef.current = onDismiss ?? (() => onClose(false));
  const [dragPreview, setDragPreview] = useState<(Point & { icon: FeatureCard["icon"] }) | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [submenu, setSubmenu] = useState<CatalogItem | null>(null);
  const submenuOpenRef = useRef(false);
  submenuOpenRef.current = submenu !== null;
  const [selection, setSelection] = useState<FeatureSelection | null>(null);
  const [recentState, setRecentState] = useState<{ readonly keys: readonly string[]; readonly ready: boolean }>({
    keys: [],
    ready: false,
  });
  const recentKeys = recentState.keys;
  const recentReady = recentState.ready;
  const modal = catalogExpanded || selection !== null;
  const { ref: menuRef, layerId } = useFloatingLayerAnchor<HTMLDivElement>({
    open: submenu !== null, anchorRef, preferAbove: false, fitContent: true, maxHeight: 412, gap: 3,
    ...(catalogExpanded ? { minWidth: 0 } : { placement: "right-start", minWidth: 220, maxWidth: 220 }),
  });
  const closeMenu = useCallback(() => setSubmenu(null), []);
  function dismissMenu() {
    closeMenu();
    anchorRef.current?.focus({ preventScroll: true });
  }
  useDismissOnOutside(submenu !== null, menuRef, anchorRef, closeMenu, layerId);

  function dismissSelection() {
    setSelection(null);
  }

  function closeSearch() {
    restoreSearchFocus.current = true;
    setSearchOpen(false);
    updateQuery("");
  }

  function changePresentation(value: boolean) {
    restoreExpandFocus.current = !value;
    scrollBeforePick.current = 0;
    restoreSearchFocus.current = false;
    setSearchOpen(false);
    updateQuery("");
    onExpandedChange(value);
  }

  function dismissCatalogLayer() {
    if (selection) dismissSelection();
    else if (submenu) dismissMenu();
    else if (!catalogExpanded && searchOpen) closeSearch();
    else onClose();
  }
  const imageAdjustmentPicker = selection?.action.kind === "image-relight" || selection?.action.kind === "image-emotion" ||
    (selection?.action.kind === "image-preset" && selection.action.scene === "portrait_texture_adjustment");
  const videoReversePicker = isVideoPromptReverse(selection?.action);
  const { ref: trapRef, containerProps } = useModalFocusTrap({
    active: modal,
    initialFocusRef: searchRef,
    onEscape: dismissCatalogLayer,
  });
  const setDialogRef = useCallback((element: HTMLElement | null) => {
    panelRef.current = element;
    trapRef(element);
  }, [trapRef]);
  useEscapeHandler({
    canHandle: () => !!panelRef.current && !panelRef.current.closest("[inert]"),
    handle: dismissCatalogLayer,
  }, !modal);
  useEscapeHandler({ canHandle: () => submenu !== null, handle: dismissMenu }, submenu !== null);

  useLayoutEffect(() => {
    if (!selection) {
      bodyRef.current?.scrollTo(0, scrollBeforePick.current);
    }
    const frame = window.requestAnimationFrame(() => {
      if (selection) {
        const dialog = panelRef.current;
        const target = videoReversePicker ? dialog
          : dialog?.querySelector<HTMLButtonElement>(".canvas-feature-picker__sidebar button[aria-pressed='true']");
        target?.focus({ preventScroll: true });
        return;
      }
      const card = returnToCard.current;
      returnToCard.current = null;
      const trigger = card ? bodyRef.current?.querySelector<HTMLButtonElement>(
        `[data-feature-key="${CSS.escape(card.dataset["featureKey"] ?? "")}"][data-feature-section="${CSS.escape(card.dataset["featureSection"] ?? "")}"]`,
      ) : null;
      const headerControl = restoreExpandFocus.current ? expandRef.current : searchRef.current ?? searchToggleRef.current;
      if (card || restoreExpandFocus.current || focusOnOpen || catalogExpanded) {
        (trigger ?? headerControl)?.focus({ preventScroll: true });
      }
      restoreExpandFocus.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [selection, videoReversePicker, catalogExpanded, focusOnOpen]);
  useLayoutEffect(() => {
    if (searchOpen) searchRef.current?.focus({ preventScroll: true });
    else if (restoreSearchFocus.current) searchToggleRef.current?.focus({ preventScroll: true });
    restoreSearchFocus.current = false;
  }, [searchOpen]);
  useLayoutEffect(() => {
    if (submenu) menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, [submenu, menuRef]);

  useEffect(() => {
    let active = true;
    const session = openRecentFeatureSession(DEFAULT_RECENT_SCOPE, normalizeRecentKey, (keys) => {
      if (active) setRecentState({ keys, ready: true });
    });
    recentSessionRef.current = session;
    session.ready.then(() => {
      if (active) setRecentState(prev => (prev.ready ? prev : { keys: [], ready: true }));
    });
    return () => {
      active = false;
      session.dispose();
      recentSessionRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (modal) return;
    const panel = panelRef.current;
    if (!panel) return;
    return animateDrawerPresence(panel, true, instantEnter);
  }, [modal, instantEnter]);

  const cancelDrag = useCallback(() => {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    if (current.moved) {
      suppressDragClick.current = true;
      setDragPreview(null);
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (drag.current && (event.key === "Escape" || !canDropRef.current?.())) {
        if (event.key === "Escape") event.preventDefault();
        cancelDrag();
      }
    };
    const onBlur = () => cancelDrag();
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [cancelDrag]);

  const isHoverCloseBlocked = useCallback(() => {
    const panel = panelRef.current;
    if (resize.current || drag.current || submenuOpenRef.current || imeComposingRef.current) return true;
    if (hasVisibleDialogOutside(panel)) return true;
    const activeEl = document.activeElement;
    if (activeEl && panel?.contains(activeEl) && isEditableElement(activeEl)) return true;
    return false;
  }, []);

  const flushPendingHoverClose = useCallback(() => {
    if (!pendingHoverCloseRef.current || pinned || modal || !transient) return;
    if (isHoverCloseBlocked()) return;
    const panel = panelRef.current;
    if (pointerInsideDrawerRef.current || panel?.matches(":hover") || trigger?.matches(":hover") || menuRef.current?.matches(":hover")) {
      pendingHoverCloseRef.current = false;
      return;
    }
    pendingHoverCloseRef.current = false;
    hadInputFocusRef.current = false;
    dismissCallbackRef.current();
  }, [isHoverCloseBlocked, menuRef, modal, pinned, transient, trigger]);

  useEffect(() => {
    if (modal || pinned || !transient) {
      pendingHoverCloseRef.current = false;
      hadInputFocusRef.current = false;
      imeComposingRef.current = false;
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = undefined;
      return;
    }
    const panel = panelRef.current;
    const isInside = (target: EventTarget | null) =>
      target instanceof Node &&
      Boolean(panel?.contains(target) || menuRef.current?.contains(target) || trigger?.contains(target));

    const scheduleClose = (delayMs = 150) => {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = window.setTimeout(() => {
        hoverCloseTimerRef.current = undefined;
        if (isHoverCloseBlocked()) {
          pendingHoverCloseRef.current = true;
          return;
        }
        if (pointerInsideDrawerRef.current || panel?.matches(":hover") || trigger?.matches(":hover") || menuRef.current?.matches(":hover")) {
          pendingHoverCloseRef.current = false;
          return;
        }
        pendingHoverCloseRef.current = false;
        hadInputFocusRef.current = false;
        dismissCallbackRef.current();
      }, delayMs);
    };

    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (isInside(event.target)) return;
      if (submenuOpenRef.current) return;
      if (hasVisibleDialogOutside(panel)) return;
      const activeEl = document.activeElement;
      const inputActive = Boolean(activeEl && panel?.contains(activeEl) && isEditableElement(activeEl));
      if (hadInputFocusRef.current || inputActive || !isHoverCloseBlocked()) {
        hadInputFocusRef.current = false;
        imeComposingRef.current = false;
        pendingHoverCloseRef.current = false;
        dismissCallbackRef.current();
      }
    };

    const onPointerMove = (event: globalThis.PointerEvent) => {
      if (event.pointerType !== "mouse" || drag.current || resize.current) return;
      if (isInside(event.target)) {
        pointerInsideDrawerRef.current = true;
        pendingHoverCloseRef.current = false;
        window.clearTimeout(hoverCloseTimerRef.current);
        hoverCloseTimerRef.current = undefined;
      } else {
        pointerInsideDrawerRef.current = false;
        if (isHoverCloseBlocked()) {
          pendingHoverCloseRef.current = true;
        } else if (hoverCloseTimerRef.current == null) {
          scheduleClose(150);
        }
      }
    };

    let observer: MutationObserver | null = null;
    let recheckTimer: number | undefined;
    if (panel && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(() => {
        if (!pendingHoverCloseRef.current) return;
        flushPendingHoverClose();
        if (pendingHoverCloseRef.current) {
          window.clearTimeout(recheckTimer);
          recheckTimer = window.setTimeout(() => {
            recheckTimer = undefined;
            flushPendingHoverClose();
          }, 220);
        }
      });
      observer.observe(panel, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ["aria-expanded", "aria-controls", "hidden", "aria-hidden"],
      });
    }

    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, { passive: true });
    return () => {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = undefined;
      window.clearTimeout(recheckTimer);
      recheckTimer = undefined;
      pendingHoverCloseRef.current = false;
      observer?.disconnect();
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointermove", onPointerMove);
    };
  }, [flushPendingHoverClose, isHoverCloseBlocked, menuRef, modal, pinned, transient, trigger]);

  useEffect(() => {
    if (!submenu && pendingHoverCloseRef.current) {
      const id = window.setTimeout(flushPendingHoverClose, 0);
      return () => window.clearTimeout(id);
    }
  }, [flushPendingHoverClose, submenu]);

  function remember(item: CatalogItem) {
    recentSessionRef.current?.record(item.key);
  }

  function complete(item: CatalogItem) {
    remember(item);
    onClose(false);
  }

  function chooseFeature(item: CatalogItem, point?: Point) {
    if (item.utility) {
      if (onChooseUtility(item.utility, point)) {
        if (point && pinned) remember(item);
        else complete(item);
      }
      return;
    }
    const { action } = item;
    if (!action) return;
    closeMenu();
    const target = selectedMedia?.kind === canvasFeatureMediaType(action)
      ? getTargets(action).find(candidate => candidate.selected) : undefined;
    if (target) {
      if (onChoose(action, target.key, item.label)) complete(item);
      return;
    }
    scrollBeforePick.current = bodyRef.current?.scrollTop ?? 0;
    returnToCard.current = anchorRef.current;
    setSelection({ ...item, action });
  }

  function availableWidths() {
    const widths = DRAWER_WIDTHS.filter(value => value <= window.innerWidth - 68);
    return widths.length ? widths : [DRAWER_WIDTHS[0]];
  }

  function saveWidth(value: DrawerWidth) {
    try { localStorage.setItem(DRAWER_WIDTH_KEY, String(value)); } catch { /* The drawer can still be resized for this session. */ }
  }

  function startResize(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    resize.current = { pointerId: event.pointerId, x: event.clientX, initial: width, current: width };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveResize(event: PointerEvent<HTMLDivElement>) {
    const current = resize.current;
    if (current?.pointerId !== event.pointerId) return;
    const requested = current.initial + event.clientX - current.x;
    const snapped = availableWidths().reduce((closest, option) =>
      Math.abs(option - requested) < Math.abs(closest - requested) ? option : closest);
    if (snapped === current.current) return;
    current.current = snapped;
    onResize(snapped);
  }

  function finishResize(event: PointerEvent<HTMLDivElement>) {
    if (resize.current?.pointerId !== event.pointerId) return;
    saveWidth(resize.current.current);
    resize.current = null;
    if (!pinned && transient && !panelRef.current?.matches(":hover")) {
      pendingHoverCloseRef.current = true;
      window.requestAnimationFrame(flushPendingHoverClose);
    }
  }

  function startUtilityDrag(event: PointerEvent<HTMLButtonElement>, item: CatalogItem) {
    if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch") return;
    if (canDropRef.current && !canDropRef.current()) return;
    drag.current = { item, origin: { x: event.clientX, y: event.clientY }, pointerId: event.pointerId, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveUtilityDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    if ((event.buttons & 1) === 0 || (canDropRef.current && !canDropRef.current())) {
      cancelDrag();
      return;
    }
    const { clientX: x, clientY: y } = event;
    if (!current.moved) {
      if (Math.hypot(x - current.origin.x, y - current.origin.y) < 5) return;
      current.moved = true;
      closeMenu();
      setDragPreview({ x, y, icon: current.item.icon });
    }
    const preview = dragPreviewRef.current;
    if (preview) {
      preview.style.left = `${x}px`;
      preview.style.top = `${y}px`;
    }
  }

  function endUtilityDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (current?.pointerId !== event.pointerId) return;
    drag.current = null;
    if (!current.moved) return;
    suppressDragClick.current = true;
    setDragPreview(null);
    if (event.type === "pointerup" && (!canDropRef.current || canDropRef.current())) {
      chooseFeature(current.item, { x: event.clientX, y: event.clientY });
    }
    if (!pinned && transient && !panelRef.current?.matches(":hover")) {
      pendingHoverCloseRef.current = true;
      window.requestAnimationFrame(flushPendingHoverClose);
    }
  }

  function updateQuery(value: string) {
    setQuery(value);
    closeMenu();
    bodyRef.current?.scrollTo(0, 0);
  }

  const terms = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const results = terms.length && remoteCatalog.enabled ? leaves.filter(item => {
    const haystack = item.searchLabels.map(label => resolveFeatureText(label)).join(" ").toLocaleLowerCase();
    return terms.every(term => haystack.includes(term));
  }) : null;
  const recent = recentKeys.flatMap(key => {
    const item = featureByKey.get(key);
    return item ? [item] : [];
  });
  const recentSkeleton = remoteCatalog.enabled && leaves.length > 0 && !results && !recentReady;
  const groups = results ? [{ label: "搜索结果", items: results, withContext: true }]
    : [...(recent.length ? [{ label: "最近使用", items: recent }] : []), ...sections];
  const retakeDuration = selectedMedia?.kind === "video" ? canvasRetakeSourceDuration(selectedMedia.key) : undefined;
  const retakeUnavailable = retakeDuration != null && retakeDuration < 4 ? "当前仅支持时长不少于 4 秒的视频进行片段重拍" : undefined;
  const actionUnavailable = (action?: CanvasFeatureAction): string | undefined => {
    if (!action) return undefined;
    const kind = canvasFeatureMediaType(action);
    if (selectedMedia && kind !== selectedMedia.kind) return `请选择${MEDIA_LABELS[kind]}素材`;
    if (action.kind === "video-retake") return retakeUnavailable;
    if (action.kind === "video-continuation" && retakeDuration != null && retakeDuration < 4) return "源视频至少需要 4 秒";
    if (action.kind === "video-separation" && action.mode !== "av" && retakeDuration != null && retakeDuration > 180) {
      return "人声和背景音提取仅支持 3 分钟以内的视频";
    }
    return undefined;
  };

  function renderSection(group: { label: string; items: readonly CatalogItem[]; withContext?: boolean }) {
    return (
      <section key={group.label} className="canvas-all-features__group" aria-label={group.label}>
        <h3>{group.label}</h3>
        <div className="canvas-all-features__grid">
          {group.items.map(card => {
            const open = submenu?.key === card.key;
            const childReasons = card.children?.map(child => actionUnavailable(child.action) ?? child.unavailable);
            const unavailable = actionUnavailable(card.action) ?? card.unavailable ??
              (childReasons?.every(Boolean) ? childReasons[0] : undefined);
            const disabled = !!unavailable || (!card.action && !card.utility && !card.children?.some(child => child.action));
            const canDrag = !catalogExpanded && (card.utility === "director" || card.utility === "clipEditor");
            const icon = !catalogExpanded && card.utility === "characterStudio" ? "hat-glasses" : card.icon;
            const hint = card.catalogHint ? resolveFeatureText(card.catalogHint) : undefined;
            const tooltip = disabled ? unavailable ?? card.unavailable ?? "暂未接入" : hint;
            return (
              <span key={card.key} data-tooltip={tooltip}>
                <button type="button" className="canvas-all-features__card" disabled={disabled}
                  data-feature-key={card.key} data-feature-section={group.label} data-feature-drag={canDrag || undefined}
                  data-video-reverse-entry={isVideoPromptReverse(card.action) ? group.label : undefined}
                  aria-haspopup={card.children ? "menu" : undefined} aria-expanded={card.children ? open : undefined}
                  aria-controls={open ? menuId : undefined} aria-description={disabled ? unavailable ?? card.unavailable : undefined}
                  onPointerDown={canDrag ? event => { suppressDragClick.current = false; startUtilityDrag(event, card); } : undefined}
                  onPointerMove={canDrag ? moveUtilityDrag : undefined}
                  onPointerUp={canDrag ? endUtilityDrag : undefined}
                  onPointerCancel={canDrag ? endUtilityDrag : undefined}
                  onLostPointerCapture={canDrag ? endUtilityDrag : undefined}
                  onClick={event => {
                    if (canDrag && event.detail !== 0 && suppressDragClick.current) return;
                    anchorRef.current = event.currentTarget;
                    if (card.children) setSubmenu(open ? null : card);
                    else chooseFeature(card);
                  }}>
                  <span className="canvas-all-features__glyph"><LibTVMediaIcon name={icon} size={18} fit={CANVAS_FEATURE_ICON_FIT[icon]} /></span>
                  <span className="canvas-all-features__tool-text">
                    <span className="canvas-all-features__tool-label">
                      <span>{card.label}</span>
                      {card.tags?.includes("hot") ? <span className="canvas-all-features__badge canvas-all-features__badge--hot" aria-label="热门">HOT</span> : null}
                      {card.badgeText ? <span className="canvas-all-features__badge canvas-all-features__badge--description">{resolveFeatureText(card.badgeText)}</span> : null}
                      {card.tags?.includes("new") ? <span className="canvas-all-features__badge canvas-all-features__badge--new">New</span> : null}
                      {card.tags?.includes("limitedFree") ? <span className="canvas-all-features__badge canvas-all-features__badge--new">限时免费</span> : null}
                    </span>
                    {group.withContext ? <small>{card.context}</small> : null}
                  </span>
                  {card.children ? <LibTVMediaIcon name="feature-chevron" size={18} className="canvas-all-features__chevron" /> : null}
                </button>
              </span>
            );
          })}
        </div>
      </section>
    );
  }

  const pickerKind = selection ? canvasFeatureMediaType(selection.action) : "image";
  const pinLabel = pinned ? "取消固定侧栏" : "固定侧栏";
  const searchVisible = catalogExpanded || searchOpen;
  const panel = (
      <section id={CANVAS_ALL_FEATURES_ID} ref={modal ? setDialogRef : panelRef} {...(modal ? containerProps : {})}
        className={`canvas-all-features canvas-all-features--${selection ? "picker" : catalogExpanded ? "expanded" : "drawer"}`}
        data-feature-catalog={!selection || undefined} data-pinned={!modal && pinned || undefined}
        data-prevent-global-shortcut=""
        data-video-reverse-picker={videoReversePicker || undefined}
        role={modal ? "dialog" : "region"} aria-modal={modal || undefined} aria-labelledby={titleId}
        onKeyDown={event => {
          if (event.key !== "Escape") event.stopPropagation();
        }}
        onPointerEnter={!modal ? () => {
          pointerInsideDrawerRef.current = true;
          pendingHoverCloseRef.current = false;
          window.clearTimeout(hoverCloseTimerRef.current);
          hoverCloseTimerRef.current = undefined;
        } : undefined}
        onPointerLeave={!modal && !pinned && transient ? () => {
          pointerInsideDrawerRef.current = false;
          if (isHoverCloseBlocked()) {
            pendingHoverCloseRef.current = true;
            return;
          }
          if (hadInputFocusRef.current) {
            pendingHoverCloseRef.current = true;
          }
        } : undefined}
        onCompositionStartCapture={() => {
          imeComposingRef.current = true;
        }}
        onCompositionEndCapture={() => {
          imeComposingRef.current = false;
        }}
        onFocusCapture={event => {
          if (isEditableElement(event.target)) hadInputFocusRef.current = true;
        }}
        onBlurCapture={event => {
          imeComposingRef.current = false;
          if (!modal && !pinned && transient && isEditableElement(event.target)) {
            window.requestAnimationFrame(flushPendingHoverClose);
          }
        }}>
        {selection ? (
          <CanvasFeatureAssetPicker titleId={titleId} kind={pickerKind}
            videoPromptLibrary={videoReversePicker ? videoPromptLibrary : undefined}
            scopedImageLibrary={selection.action.kind === "image-hd" || selection.action.kind === "image-camera" || imageAdjustmentPicker}
            imageAdjustment={imageAdjustmentPicker}
            elementEditing={selection.action.kind === "image-local" && selection.action.mode === "elements"}
            historyCanvasId={canvasId} confirmSelection
            onImportFile={videoReversePicker ? undefined : signal => onChooseFile(pickerKind, null, signal)}
            targets={getTargets(selection.action)} listAssets={listAssets} hasCloud={hasCloud} onBack={dismissSelection}
            onChoose={key => { if (onChoose(selection.action, key, selection.label)) complete(selection); }}
            onChooseAsset={asset => { if (onChooseAsset(selection.action, asset, selection.label)) complete(selection); }}
            onChooseFile={async (path, signal) => {
              if (path) {
                const src = toMediaSrc(path);
                const existing = getTargets(selection.action).find(target => target.previewSrc === src);
                if (existing) {
                  if (onChoose(selection.action, existing.key, selection.label)) complete(selection);
                  return;
                }
              }
              const asset = await onChooseFile(pickerKind, path, signal);
              if (asset && !signal.aborted && onChooseAsset(selection.action, asset, selection.label)) complete(selection);
            }} />
        ) : (
          <>
            <header className="canvas-all-features__header">
              <h2 id={titleId} className={!catalogExpanded && searchOpen ? "sr-only" : undefined}>全部功能</h2>
              {searchVisible ? <div className="canvas-all-features__search">
                <LibTVMediaIcon name="feature-search" size={16} />
                <input ref={searchRef} type="search" value={query} aria-label="搜索功能" placeholder="搜索功能"
                  onChange={event => updateQuery(event.target.value)} />
                <button type="button" aria-label="清空搜索" onClick={() => {
                  if (!query && !catalogExpanded) { closeSearch(); return; }
                  updateQuery("");
                  searchRef.current?.focus();
                }}><LibTVMediaIcon name="library-q4-close" size={14} /></button>
              </div> : <>
                <button ref={searchToggleRef} type="button" className="canvas-all-features__close" aria-label="搜索功能"
                  aria-expanded={false} onClick={() => setSearchOpen(true)}><LibTVMediaIcon name="all-features-search" size={14} /></button>
                <button ref={expandRef} type="button" className="canvas-all-features__expand" onClick={() => changePresentation(true)}>
                  <LibTVMediaIcon name="all-features-expand" size={14} />展开
                </button>
                <button type="button" className="canvas-all-features__close" aria-label={pinLabel} aria-pressed={pinned}
                  data-tooltip={pinLabel} onClick={onPin}>
                  <LibTVMediaIcon name={pinned ? "icon-sidebar-left" : "icon-sidebar-left-unpinned"} size={14} />
                </button>
              </>}
              {catalogExpanded ? <>
                <button type="button" className="canvas-all-features__close" aria-label="收起全部功能"
                  data-tooltip="收起" onClick={() => changePresentation(false)}>
                  <LibTVMediaIcon name="editor-arrow-minimize" size={16} />
                </button>
                <button type="button" className="canvas-all-features__close" aria-label="关闭" onClick={() => onClose()}>
                  <LibTVMediaIcon name="library-q4-close" size={16} />
                </button>
              </> : null}
            </header>
            {!remoteCatalog.enabled || !leaves.length ? (
              <div className="canvas-all-features__empty">
                <p role="status">暂无可用功能</p>
              </div>
            ) : results && !results.length ? (
              <div className="canvas-all-features__empty">
                <LibTVMediaIcon name="page-cross" size={catalogExpanded ? 32 : 28} />
                <div className="canvas-all-features__empty-text">
                  <p role="status">{catalogExpanded ? "未找到相关功能" : "未找到功能"}</p>
                  {!catalogExpanded ? <p className="canvas-all-features__empty-subtitle">未找到匹配的资源,请尝试其他搜索词</p> : null}
                </div>
                <button type="button" onClick={() => { updateQuery(""); searchRef.current?.focus(); }}>清空关键词</button>
              </div>
            ) : (
              <div ref={bodyRef} className="canvas-all-features__body" onScroll={closeMenu}>
                {recentSkeleton ? (
                  <section className="canvas-all-features__group" aria-hidden="true" data-testid="recent-tools-skeleton">
                    <h3>最近使用</h3>
                    <div className="canvas-all-features__grid">
                      {[0, 1, 2].map(index => (
                        <div key={index} className="canvas-all-features__skeleton-tool" data-testid="recent-tool-skeleton-item">
                          <span className="canvas-all-features__skeleton-icon" />
                          <span className="canvas-all-features__skeleton-label" />
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}
                {groups.map(renderSection)}
              </div>
            )}
            {submenu ? (
              <div id={menuId} ref={menuRef} role="menu" aria-label={submenu.label} className="canvas-all-features__choices"
                data-prevent-global-shortcut=""
                onKeyDown={event => {
                  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.defaultPrevented) return;
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    dismissMenu();
                    return;
                  }
                  const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
                  if (!items.length) return;
                  const index = items.indexOf(document.activeElement as HTMLButtonElement);
                  const next = event.key === "ArrowDown" ? (index + 1) % items.length
                    : event.key === "ArrowUp" ? (index - 1 + items.length) % items.length
                    : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
                  if (next != null) { event.preventDefault(); items[next]?.focus(); }
                }}>
                {featureLeaves(submenu).map(child => {
                  const reason = actionUnavailable(child.action) ?? child.unavailable ?? (!child.action ? "暂未接入" : undefined);
                  return <span key={child.key} data-tooltip={reason}>
                    <button type="button" role="menuitem" disabled={!!reason} aria-description={reason}
                      onClick={() => chooseFeature(child)}>{child.label}</button>
                  </span>;
                })}
              </div>
            ) : null}
            {!catalogExpanded ? <div className="canvas-all-features__resize" role="separator" tabIndex={0}
              aria-label="调整侧栏宽度" aria-orientation="vertical" aria-valuemin={320} aria-valuemax={540} aria-valuenow={width}
              onPointerDown={startResize} onPointerMove={moveResize} onPointerUp={finishResize}
              onPointerCancel={finishResize} onLostPointerCapture={finishResize}
              onKeyDown={event => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const options = availableWidths();
                const current = options.lastIndexOf(width) === -1 ? options.length - 1 : options.lastIndexOf(width);
                const next = options[current + (event.key === "ArrowRight" ? 1 : -1)];
                if (next === undefined) return;
                onResize(next);
                saveWidth(next);
              }} /> : null}
          </>
        )}
      </section>
  );
  if (modal) return createPortal(
    <div className="canvas-all-features-scrim" onClick={event => {
      if (event.target === event.currentTarget) {
        if (selection) dismissSelection();
        else onClose();
      }
    }}>{panel}</div>, document.body,
  );
  return <>{panel}{dragPreview ? createPortal(<span ref={dragPreviewRef} className="canvas-all-features__glyph canvas-all-features__drag-preview"
    aria-hidden="true" style={{ left: dragPreview.x, top: dragPreview.y }}>
    <LibTVMediaIcon name={dragPreview.icon} size={18} fit={CANVAS_FEATURE_ICON_FIT[dragPreview.icon]} />
  </span>, document.body) : null}</>;
}
