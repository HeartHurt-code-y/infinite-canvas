import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { downloadPercent, useAppUpdate } from "../../lib/appUpdate";
import { isDesktopRuntime } from "../../lib/backend";
import { useDismissOnOutside, useFloatingLayerAnchor } from "../create/useFloatingLayerAnchor";
import {
  PROJECT_SESSION_LABELS,
  useProjectSessionStates,
  type ProjectSessionStatus,
} from "../home/projectSessionState";
import { readProjectCovers } from "../home/homeStorage";
import { CanvasContextMenu } from "./CanvasContextMenu";
import "./DesktopTabBar.css";

export interface DesktopTabItem {
  readonly id: string;
  readonly name: string;
}

export interface DesktopTabBarProps {
  readonly tabs: readonly DesktopTabItem[];
  /** 全部活跃项目（供 `+` 项目搜索/新建浮层检索与快速打开）。 */
  readonly allProjects?: readonly DesktopTabItem[];
  readonly activeTabId: string | null;
  readonly homeActive: boolean;
  readonly busy?: boolean;
  readonly inert?: boolean;
  /** 新建项目进行中时展示 `pending` 创建中标签态。 */
  readonly pendingTabTitle?: string | null;
  readonly onGoHome: () => void;
  readonly onSelectTab: (id: string) => void;
  readonly onOpenProject?: (id: string) => void;
  readonly onCloseTab: (id: string) => void;
  readonly onCloseOtherTabs: (id: string) => void;
  readonly onNewTab: () => void;
  readonly onRenameTab: (id: string, name: string) => void;
  readonly onDuplicateTab: (id: string) => void;
  readonly onRefreshTab?: (id: string) => void;
  readonly onMoveTab: (sourceId: string, targetIndex: number) => void;
  readonly onOpenSettings?: (section?: "general" | "models" | "about") => void;
  readonly onCloseWindow?: (() => void) | undefined;
}

const TAB_DRAG_MIME = "application/x-infinite-canvas-tab";

function extractPastedProjectId(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^canvas-[a-zA-Z0-9_-]{4,}$/.test(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    const paramId = parsed.searchParams.get("projectId")?.trim() || parsed.searchParams.get("spaceId")?.trim();
    if (paramId) return paramId;
  } catch {
    // Plain text keyword, not a URL.
  }
  return null;
}

function HomeIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M14.625 8.1735C14.625 7.51587 14.6202 7.29146 14.5657 7.09098C14.5133 6.89841 14.4274 6.71661 14.3115 6.55411C14.1909 6.38497 14.02 6.23886 13.511 5.82242L10.9234 3.70572C10.511 3.3683 10.2251 3.1347 9.9866 2.96744C9.75391 2.80425 9.59823 2.72738 9.45706 2.68766C9.15818 2.60358 8.84187 2.60358 8.54299 2.68766C8.40182 2.72738 8.24614 2.80425 8.01345 2.96744C7.77498 3.1347 7.4891 3.3683 7.07669 3.70572L4.48904 5.82242C3.98006 6.23886 3.80914 6.38497 3.6885 6.55411C3.57265 6.71661 3.48672 6.89841 3.43435 7.09098C3.37983 7.29146 3.37503 7.51587 3.37503 8.1735V12.0553C3.37503 12.6945 3.37525 13.1403 3.40359 13.4872C3.43141 13.8275 3.4834 14.0232 3.55886 14.1713C3.72065 14.4888 3.97892 14.7471 4.29641 14.9088C4.44453 14.9843 4.6402 15.0356 4.98049 15.0634C5.32744 15.0917 5.77312 15.0927 6.41238 15.0927H11.5877C12.2269 15.0927 12.6726 15.0917 13.0196 15.0634C13.3598 15.0356 13.5555 14.9843 13.7036 14.9088C14.0211 14.7471 14.2794 14.4888 14.4412 14.1713C14.5167 14.0232 14.5686 13.8275 14.5965 13.4872C14.6248 13.1403 14.625 12.6945 14.625 12.0553V8.1735ZM12.1875 12.0927C12.4982 12.0927 12.75 12.3445 12.75 12.6552C12.7499 12.9658 12.4981 13.2177 12.1875 13.2177H5.81253C5.50192 13.2177 5.25011 12.9658 5.25003 12.6552C5.25003 12.3445 5.50187 12.0927 5.81253 12.0927H12.1875ZM15.75 12.0553C15.75 12.676 15.7508 13.1754 15.7178 13.5788C15.6843 13.9887 15.6129 14.3487 15.4431 14.6818C15.1735 15.211 14.7433 15.6412 14.2141 15.9108C13.881 16.0805 13.521 16.1512 13.1111 16.1847C12.7077 16.2177 12.2084 16.2177 11.5877 16.2177H6.41238C5.79167 16.2177 5.29232 16.2177 4.88894 16.1847C4.47901 16.1512 4.11904 16.0805 3.78591 15.9108C3.25673 15.6412 2.82656 15.211 2.55691 14.6818C2.38717 14.3487 2.31575 13.9887 2.28225 13.5788C2.2493 13.1754 2.25003 12.676 2.25003 12.0553V8.1735C2.25003 7.57751 2.24572 7.17523 2.3489 6.79581C2.43622 6.47471 2.57975 6.17171 2.77297 5.90079C3.00129 5.58068 3.31513 5.32897 3.77639 4.95157L6.36404 2.83488C6.76372 2.50787 7.08688 2.24283 7.36746 2.04606C7.65384 1.84521 7.92752 1.69259 8.23831 1.60514C8.73651 1.46495 9.26355 1.46495 9.76174 1.60514C10.0725 1.69259 10.3462 1.84521 10.6326 2.04606C10.9132 2.24283 11.2363 2.50787 11.636 2.83488L14.2237 4.95157C14.6849 5.32897 14.9988 5.58068 15.2271 5.90079C15.4203 6.17171 15.5638 6.47471 15.6511 6.79581C15.7543 7.17523 15.75 7.57751 15.75 8.1735V12.0553Z"
        fill="currentColor"
      />
    </svg>
  );
}

function ProjectGraphIcon({ size = 16, active = true }: { readonly size?: number; readonly active?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 7.01335C4.55228 7.01335 5 7.46106 5 8.01335C5 8.56563 4.55228 9.01335 4 9.01335C3.44772 9.01335 3 8.56563 3 8.01335C3 7.46106 3.44772 7.01335 4 7.01335ZM12 11.0133C12.5523 11.0133 13 11.4611 13 12.0133C13 12.5656 12.5523 13.0133 12 13.0133C11.4477 13.0133 11 12.5656 11 12.0133C11 11.4611 11.4477 11.0133 12 11.0133ZM12 3.01335C12.5523 3.01335 13 3.46106 13 4.01335C13 4.56563 12.5523 5.01335 12 5.01335C11.4477 5.01335 11 4.56563 11 4.01335C11 3.46106 11.4477 3.01335 12 3.01335ZM12 2.01335C11.0683 2.01335 10.288 2.65107 10.0658 3.51335H10C8.61926 3.51335 7.5 4.6326 7.5 6.01335C7.5 6.8418 6.82846 7.51335 6 7.51335H5.9349C5.7127 6.65099 4.93174 6.01335 4 6.01335C2.89543 6.01335 2 6.90878 2 8.01335C2 9.11792 2.89543 10.0133 4 10.0133C4.93174 10.0133 5.7127 9.3757 5.9349 8.51335H6C6.82846 8.51335 7.5 9.18489 7.5 10.0133C7.5 11.3941 8.61925 12.5133 10 12.5133H10.0658C10.288 13.3756 11.0683 14.0133 12 14.0133C13.1046 14.0133 14 13.1179 14 12.0133C14 10.9088 13.1046 10.0133 12 10.0133C11.0683 10.0133 10.288 10.6511 10.0658 11.5133H10C9.17155 11.5133 8.5 10.8418 8.5 10.0133C8.5 9.19564 8.10759 8.46947 7.50065 8.01335C8.10759 7.55723 8.5 6.83105 8.5 6.01335C8.5 5.18489 9.17154 4.51335 10 4.51335H10.0658C10.288 5.37562 11.0683 6.01335 12 6.01335C13.1046 6.01335 14 5.11792 14 4.01335C14 2.90878 13.1046 2.01335 12 2.01335Z"
        fill="currentColor"
        fillOpacity={active ? 1 : 0.6}
      />
    </svg>
  );
}

function PickerFallbackIcon() {
  return (
    <svg width="18" height="18" stroke="currentColor" fill="none" aria-hidden="true">
      <circle cx="4" cy="9" r="2" />
      <circle cx="13" cy="4" r="2" />
      <circle cx="13" cy="14" r="2" />
      <path d="m6 8 5-3M6 10l5 3" />
    </svg>
  );
}

function UpdateDownloadIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
      <path
        d="M1.5 8.625V7.375C1.5 7.16789 1.66789 7 1.875 7C2.08211 7 2.25 7.16789 2.25 7.375V8.625C2.25 9.24632 2.75368 9.75 3.375 9.75H8.625C9.24632 9.75 9.75 9.24632 9.75 8.625V7.375C9.75 7.16789 9.91789 7 10.125 7C10.3321 7 10.5 7.16789 10.5 7.375V8.625C10.5 9.66053 9.66053 10.5 8.625 10.5H3.375C2.33947 10.5 1.5 9.66053 1.5 8.625ZM5.625 1.875C5.625 1.66789 5.79289 1.5 6 1.5C6.2071 1.5 6.375 1.66789 6.375 1.875V6.59473L7.48486 5.48486C7.63131 5.33842 7.86869 5.33842 8.01514 5.48486C8.16158 5.63131 8.16158 5.86869 8.01514 6.01514L6.26514 7.76514C6.19481 7.83546 6.09945 7.875 6 7.875C5.90055 7.875 5.80519 7.83546 5.73486 7.76514L3.98486 6.01514C3.83842 5.86869 3.83842 5.63131 3.98486 5.48486C4.13131 5.33842 4.36869 5.33842 4.51514 5.48486L5.625 6.59473V1.875Z"
        fill="currentColor"
      />
    </svg>
  );
}

function SessionStatusIcon({
  status,
  size = 16,
}: {
  readonly status: ProjectSessionStatus;
  readonly size?: number;
}) {
  if (status === "running") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        className="desktop-project-session-icon"
        data-project-session-status="running"
        aria-label="执行中"
      >
        <path
          d="M13.525 8C13.525 4.94863 11.0514 2.475 8 2.475C4.94863 2.475 2.475 4.94863 2.475 8C2.475 11.0514 4.94863 13.525 8 13.525C8.26924 13.525 8.4875 13.7433 8.4875 14.0125C8.4875 14.2817 8.26924 14.5 8 14.5C4.41015 14.5 1.5 11.5899 1.5 8C1.5 4.41015 4.41015 1.5 8 1.5C11.5899 1.5 14.5 4.41015 14.5 8C14.5 9.25153 14.1458 10.4218 13.532 11.4144C13.3904 11.6433 13.09 11.7145 12.861 11.5731C12.6321 11.4315 12.5607 11.1305 12.7023 10.9015C13.2237 10.0585 13.525 9.06526 13.525 8Z"
          fill="currentColor"
          fillOpacity="0.72"
        />
      </svg>
    );
  }
  if (status === "waiting") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        className="desktop-project-session-icon"
        data-project-session-status="waiting"
        aria-label="待确认"
      >
        <circle cx="8" cy="8" r="6" stroke="#FF8A7A" strokeWidth="1.25" strokeDasharray="2.8 2.4" strokeLinecap="round" />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className="desktop-project-session-icon"
      data-project-session-status="completed"
      aria-label="已完成"
    >
      <path
        d="M8 1.33301C11.6819 1.33301 14.667 4.3181 14.667 8C14.667 11.6819 11.6819 14.667 8 14.667C4.3181 14.667 1.33301 11.6819 1.33301 8C1.33301 4.3181 4.3181 1.33301 8 1.33301ZM8 2.33301C4.87039 2.33301 2.33301 4.87039 2.33301 8C2.33301 11.1296 4.87039 13.667 8 13.667C11.1296 13.667 13.667 11.1296 13.667 8C13.667 4.87039 11.1296 2.33301 8 2.33301ZM9.78027 5.85059C9.95514 5.63689 10.2697 5.60542 10.4834 5.78027C10.6968 5.9552 10.7285 6.2698 10.5537 6.4834L7.55371 10.1494C7.46425 10.2587 7.33245 10.3259 7.19141 10.333C7.0504 10.3399 6.91329 10.2864 6.81348 10.1865L5.47949 8.85352C5.28449 8.65832 5.28455 8.34172 5.47949 8.14648C5.6747 7.9513 5.99126 7.9514 6.18652 8.14648L7.12988 9.08887L9.78027 5.85059Z"
        fill="#2ECC71"
      />
    </svg>
  );
}

function ProjectSessionBadge({ status }: { readonly status: ProjectSessionStatus | undefined }) {
  if (!status) return null;
  return (
    <span className="desktop-project-session-badge" data-project-session-status={status}>
      <SessionStatusIcon status={status} size={14} />
      <span>{PROJECT_SESSION_LABELS[status]}</span>
    </span>
  );
}

function CloseSmallIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M10.0036 5.28947C10.1989 5.09428 10.5154 5.09423 10.7107 5.28947C10.9058 5.48472 10.9058 5.80126 10.7107 5.9965L8.70675 7.99976L10.7107 10.0037C10.9058 10.1989 10.9059 10.5155 10.7107 10.7107C10.5154 10.9059 10.1989 10.9058 10.0036 10.7107L7.99972 8.70679L5.99646 10.7107C5.80122 10.9059 5.48467 10.9059 5.28943 10.7107C5.09419 10.5155 5.09424 10.1989 5.28943 10.0037L7.29269 7.99976L5.28943 5.9965C5.09417 5.80124 5.09417 5.48473 5.28943 5.28947C5.48469 5.09421 5.8012 5.09421 5.99646 5.28947L7.99972 7.29273L10.0036 5.28947Z"
        fill="currentColor"
      />
    </svg>
  );
}

function CloseMediumIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M11.4798 3.81315C11.6751 3.61789 11.9916 3.61789 12.1868 3.81315C12.3821 4.00841 12.3821 4.32492 12.1868 4.52018L8.70703 8L12.1868 11.4798C12.3821 11.6751 12.3821 11.9916 12.1868 12.1868C11.9916 12.3821 11.6751 12.3821 11.4798 12.1868L8 8.70703L4.52018 12.1868C4.32492 12.3821 4.00841 12.3821 3.81315 12.1868C3.61789 11.9916 3.61789 11.6751 3.81315 11.4798L7.29297 8L3.81315 4.52018C3.61789 4.32492 3.61789 4.00841 3.81315 3.81315C4.00841 3.61789 4.32492 3.61789 4.52018 3.81315L8 7.29297L11.4798 3.81315Z"
        fill="currentColor"
      />
    </svg>
  );
}

function AddIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M7.5 13.3333V8.5H2.66667C2.39052 8.5 2.16667 8.27614 2.16667 8C2.16667 7.72386 2.39052 7.5 2.66667 7.5H7.5V2.66667C7.5 2.39052 7.72386 2.16667 8 2.16667C8.27614 2.16667 8.5 2.39052 8.5 2.66667V7.5H13.3333C13.6095 7.5 13.8333 7.72386 13.8333 8C13.8333 8.27614 13.6095 8.5 13.3333 8.5H8.5V13.3333C8.5 13.6095 8.27614 13.8333 8 13.8333C7.72386 13.8333 7.5 13.6095 7.5 13.3333Z"
        fill="currentColor"
        fillOpacity="0.6"
      />
    </svg>
  );
}

function ChevronDownIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.31311 6.35348C2.11785 6.15822 2.11785 5.84171 2.31311 5.64645C2.50838 5.45119 2.82488 5.45119 3.02014 5.64645L7.41077 10.0371C7.73618 10.3624 8.26374 10.3624 8.58916 10.0371L12.9798 5.64645C13.175 5.45119 13.4915 5.45119 13.6868 5.64645C13.8821 5.84171 13.8821 6.15822 13.6868 6.35348L9.29619 10.7441C8.58025 11.4599 7.41967 11.4599 6.70374 10.7441L2.31311 6.35348Z"
        fill="currentColor"
        fillOpacity="0.6"
      />
    </svg>
  );
}

function TabTitleEditor({
  initialValue,
  onSave,
  onCancel,
}: {
  readonly initialValue: string;
  readonly onSave: (value: string) => void;
  readonly onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const finishedRef = useRef(false);
  const [value, setValue] = useState(initialValue);

  useLayoutEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const commit = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const trimmed = value.trim();
    if (!trimmed || trimmed === initialValue.trim()) {
      onCancel();
      return;
    }
    onSave(trimmed);
  }, [initialValue, onCancel, onSave, value]);

  return (
    <input
      ref={inputRef}
      className="desktop-tab-bar__title-input"
      aria-label="项目名称"
      value={value}
      onChange={(event) => {
        setValue(Array.from(event.target.value).slice(0, 20).join(""));
      }}
      onBlur={commit}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          finishedRef.current = true;
          onCancel();
        }
      }}
    />
  );
}

export const DesktopTabBar = memo(function DesktopTabBar({
  tabs,
  allProjects,
  activeTabId,
  homeActive,
  busy = false,
  inert = false,
  pendingTabTitle = null,
  onGoHome,
  onSelectTab,
  onOpenProject,
  onCloseTab,
  onCloseOtherTabs,
  onNewTab,
  onRenameTab,
  onDuplicateTab,
  onRefreshTab,
  onMoveTab,
  onOpenSettings,
  onCloseWindow,
}: DesktopTabBarProps) {
  const desktop = isDesktopRuntime();
  const isMacOS = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
  const stripRef = useRef<HTMLDivElement>(null);
  const pendingRef = useRef<HTMLDivElement>(null);
  const allTabsTriggerRef = useRef<HTMLButtonElement>(null);
  const pickerTriggerRef = useRef<HTMLButtonElement>(null);
  const appMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const pickerInputRef = useRef<HTMLInputElement>(null);
  const pickerListRef = useRef<HTMLDivElement>(null);

  const [allTabsOpen, setAllTabsOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [appMenuOpen, setAppMenuOpen] = useState(false);
  const [pickerRawInput, setPickerRawInput] = useState("");
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerActiveIndex, setPickerActiveIndex] = useState(-1);
  const pickerComposingRef = useRef(false);

  const [maximized, setMaximized] = useState(false);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<{ readonly id: string; readonly x: number; readonly y: number } | null>(null);

  const sessionStates = useProjectSessionStates();
  const updateState = useAppUpdate();

  const updatePill = useMemo(() => {
    if (updateState.status === "ready") {
      return { kind: "ready" as const, label: "重启更新" };
    }
    if (updateState.status === "downloading" || updateState.status === "preparing") {
      const pct = downloadPercent(updateState.downloadedBytes, updateState.totalBytes);
      return {
        kind: "downloading" as const,
        label: pct > 0 && pct < 100 ? `更新中 ${pct}%` : "更新中…",
      };
    }
    if (updateState.status === "available" && updateState.availableVersion) {
      return { kind: "available" as const, label: "有新版本" };
    }
    return { kind: "none" as const, label: "" };
  }, [updateState.availableVersion, updateState.downloadedBytes, updateState.status, updateState.totalBytes]);

  const allTabsLayer = useFloatingLayerAnchor<HTMLElement>({
    open: allTabsOpen,
    anchorRef: allTabsTriggerRef,
    align: "end",
    preferAbove: false,
    minWidth: 260,
    maxWidth: 320,
    maxHeight: 420,
    gap: 6,
  });

  const pickerLayer = useFloatingLayerAnchor<HTMLDivElement>({
    open: pickerOpen,
    anchorRef: pickerTriggerRef,
    align: "start",
    preferAbove: false,
    minWidth: 312,
    maxWidth: 360,
    maxHeight: 480,
    gap: 6,
  });

  useDismissOnOutside(
    allTabsOpen,
    allTabsLayer.ref,
    allTabsTriggerRef,
    () => setAllTabsOpen(false),
    allTabsLayer.layerId,
  );
  useDismissOnOutside(
    pickerOpen,
    pickerLayer.ref,
    pickerTriggerRef,
    () => setPickerOpen(false),
    pickerLayer.layerId,
  );
  useEscapeHandler(
    {
      canHandle: () => allTabsOpen || pickerOpen || appMenuOpen,
      handle: () => {
        if (pickerOpen) {
          setPickerOpen(false);
          pickerTriggerRef.current?.focus({ preventScroll: true });
          return;
        }
        if (allTabsOpen) {
          setAllTabsOpen(false);
          allTabsTriggerRef.current?.focus({ preventScroll: true });
          return;
        }
        if (appMenuOpen) {
          setAppMenuOpen(false);
          appMenuTriggerRef.current?.focus({ preventScroll: true });
        }
      },
    },
    allTabsOpen || pickerOpen || appMenuOpen,
  );

  // 对齐 LibTV `product-tabs` ProjectPicker：250ms 防抖 + IME 组合保护。
  useEffect(() => {
    if (!pickerOpen) return;
    const trimmed = pickerRawInput.trim();
    if (!trimmed) {
      setPickerQuery("");
      setPickerActiveIndex(-1);
      return;
    }
    if (pickerComposingRef.current) return;
    const timer = window.setTimeout(() => {
      setPickerQuery(trimmed);
      setPickerActiveIndex(-1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [pickerOpen, pickerRawInput]);

  useLayoutEffect(() => {
    if (!pickerOpen) return;
    pickerInputRef.current?.focus();
    if (pickerListRef.current) pickerListRef.current.scrollTop = 0;
  }, [pickerOpen]);

  useLayoutEffect(() => {
    if (pickerActiveIndex >= 0) {
      pickerListRef.current
        ?.querySelector('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [pickerActiveIndex]);

  useLayoutEffect(() => {
    stripRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, homeActive, tabs.length]);

  useLayoutEffect(() => {
    if (pendingTabTitle) {
      pendingRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [pendingTabTitle]);

  useEffect(() => {
    if (!desktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/window")
      .then(async ({ getCurrentWindow }) => {
        if (disposed) return;
        const appWindow = getCurrentWindow();
        const sync = async () => {
          try {
            const next = await appWindow.isMaximized();
            if (!disposed) setMaximized(next);
          } catch {
            // Ignore transient window state query errors.
          }
        };
        await sync();
        unlisten = await appWindow.onResized(() => {
          void sync();
        });
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [desktop]);

  const runWindowAction = useCallback(
    async (action: "minimize" | "toggle-maximize" | "close") => {
      if (!desktop) return;
      if (action === "close" && onCloseWindow) {
        onCloseWindow();
        return;
      }
      try {
        const { getCurrentWindow } = await import("@tauri-apps/api/window");
        const appWindow = getCurrentWindow();
        if (action === "minimize") {
          await appWindow.minimize();
        } else if (action === "toggle-maximize") {
          await appWindow.toggleMaximize();
          setMaximized(await appWindow.isMaximized());
        } else {
          await appWindow.close();
        }
      } catch {
        // Window command failed; native controls/menu remain available.
      }
    },
    [desktop, onCloseWindow],
  );

  const pickerCovers = useMemo(() => (pickerOpen ? readProjectCovers() : {}), [pickerOpen]);
  const pickerProjects = useMemo(() => {
    const source = allProjects ?? tabs;
    if (!pickerQuery) return source;
    const pastedId = extractPastedProjectId(pickerQuery);
    const lower = pickerQuery.toLocaleLowerCase();
    return source.filter((item) => {
      if (pastedId && item.id === pastedId) return true;
      return item.name.toLocaleLowerCase().includes(lower) || item.id.toLocaleLowerCase().includes(lower);
    });
  }, [allProjects, pickerQuery, tabs]);

  // 对齐 LibTV `d2`: 无关键词时首行是 `null`（代表“新建项目”）。
  const pickerRows: readonly (DesktopTabItem | null)[] = useMemo(
    () => (pickerQuery ? pickerProjects : [null, ...pickerProjects]),
    [pickerProjects, pickerQuery],
  );

  const handlePickerSelect = useCallback(
    (entry: DesktopTabItem | null) => {
      setPickerOpen(false);
      setPickerRawInput("");
      setPickerQuery("");
      setPickerActiveIndex(-1);
      if (entry === null) {
        onNewTab();
        return;
      }
      if (onOpenProject) onOpenProject(entry.id);
      else onSelectTab(entry.id);
    },
    [onNewTab, onOpenProject, onSelectTab],
  );

  const appMenuPos = useMemo(() => {
    if (!appMenuOpen || !appMenuTriggerRef.current) return null;
    const rect = appMenuTriggerRef.current.getBoundingClientRect();
    return { x: Math.round(rect.left), y: Math.round(rect.bottom + 4) };
  }, [appMenuOpen]);

  return (
    <>
      <header
        className={`desktop-tab-bar${isMacOS ? " is-darwin" : " is-win32"}`}
        data-tauri-drag-region=""
        inert={inert || undefined}
        onDoubleClick={(event) => {
          if (!desktop) return;
          const target = event.target as HTMLElement | null;
          if (target?.closest("button, input, [role='tab']")) return;
          void runWindowAction("toggle-maximize");
        }}
      >
        {isMacOS ? (
          <div className="desktop-tab-bar__traffic-light-space" data-tauri-drag-region="" />
        ) : (
          <button
            ref={appMenuTriggerRef}
            type="button"
            className={`desktop-tab-bar__app-menu${appMenuOpen ? " is-selected" : ""}`}
            aria-label="应用菜单"
            aria-haspopup="menu"
            aria-expanded={appMenuOpen}
            onClick={() => {
              setAllTabsOpen(false);
              setPickerOpen(false);
              setAppMenuOpen((current) => !current);
            }}
          >
            无限画布
          </button>
        )}

        <button
          type="button"
          className={`desktop-tab-bar__icon-btn desktop-tab-bar__home${homeActive ? " is-selected" : ""}`}
          aria-label="首页"
          data-tooltip="首页"
          disabled={busy}
          onClick={onGoHome}
        >
          <HomeIcon />
        </button>

        {updatePill.kind !== "none" ? (
          <button
            type="button"
            className="desktop-tab-bar__update"
            disabled={updatePill.kind === "downloading"}
            onClick={() => onOpenSettings?.("about")}
          >
            <UpdateDownloadIcon />
            <span>{updatePill.label}</span>
          </button>
        ) : null}

        <span className="desktop-tab-bar__toolbar-sep" aria-hidden="true" />

        <div className="desktop-tab-bar__middle" data-tauri-drag-region="">
          <div
            ref={stripRef}
            className="desktop-tab-bar__strip"
            role="tablist"
            aria-label="项目标签页"
          >
            {tabs.map((tab, index) => {
              const selected = !homeActive && tab.id === activeTabId;
              const renaming = renamingId === tab.id;
              const status = sessionStates.get(tab.id);
              return (
                <div
                  key={tab.id}
                  role="tab"
                  aria-selected={selected}
                  tabIndex={selected ? 0 : -1}
                  className="desktop-tab-bar__tab"
                  draggable={!renaming}
                  title={tab.name}
                  onClick={() => {
                    if (!renaming && !busy) onSelectTab(tab.id);
                  }}
                  onDoubleClick={(event) => {
                    if (renaming || busy) return;
                    event.preventDefault();
                    event.stopPropagation();
                    setRenamingId(tab.id);
                  }}
                  onKeyDown={(event) => {
                    if (renaming) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      if (!busy) onSelectTab(tab.id);
                    } else if (event.key === "F2") {
                      event.preventDefault();
                      if (!busy) setRenamingId(tab.id);
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    setContextMenu({ id: tab.id, x: event.clientX, y: event.clientY });
                  }}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(TAB_DRAG_MIME, tab.id);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDragOver={(event) => {
                    if (event.dataTransfer.types.includes(TAB_DRAG_MIME)) {
                      event.preventDefault();
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    const sourceId = event.dataTransfer.getData(TAB_DRAG_MIME);
                    if (sourceId && sourceId !== tab.id && tabs.some((item) => item.id === sourceId)) {
                      onMoveTab(sourceId, index);
                    }
                  }}
                >
                  <span className="desktop-tab-bar__project-icon">
                    {status ? (
                      <SessionStatusIcon status={status} size={16} />
                    ) : (
                      <ProjectGraphIcon size={16} active={selected} />
                    )}
                  </span>
                  <div className="desktop-tab-bar__label">
                    {renaming ? (
                      <TabTitleEditor
                        initialValue={tab.name}
                        onSave={(nextName) => {
                          setRenamingId(null);
                          onRenameTab(tab.id, nextName);
                        }}
                        onCancel={() => setRenamingId(null)}
                      />
                    ) : (
                      <span className="desktop-tab-bar__title">{tab.name}</span>
                    )}
                  </div>
                  <span className="desktop-tab-bar__tab-sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="desktop-tab-bar__close"
                    aria-label={`关闭 ${tab.name}`}
                    disabled={busy}
                    onDoubleClick={(event) => event.stopPropagation()}
                    onClick={(event) => {
                      event.stopPropagation();
                      onCloseTab(tab.id);
                    }}
                  >
                    <CloseSmallIcon />
                  </button>
                </div>
              );
            })}
            {pendingTabTitle ? (
              <div
                ref={pendingRef}
                className="desktop-tab-bar__tab is-pending"
                aria-busy="true"
                aria-disabled="true"
                data-pending="true"
                title={pendingTabTitle}
              >
                <span className="desktop-tab-bar__project-icon">
                  <SessionStatusIcon status="running" size={16} />
                </span>
                <div className="desktop-tab-bar__label">
                  <span className="desktop-tab-bar__title">{pendingTabTitle}</span>
                  <span className="desktop-tab-bar__sr-only">创建中</span>
                </div>
              </div>
            ) : null}
          </div>

          <button
            ref={pickerTriggerRef}
            type="button"
            className={`desktop-tab-bar__icon-btn desktop-tab-bar__new${pickerOpen ? " is-selected" : ""}`}
            aria-label="新建项目"
            aria-haspopup="dialog"
            aria-expanded={pickerOpen}
            data-tooltip={pickerOpen ? undefined : "新建项目"}
            disabled={busy}
            onClick={() => {
              setAllTabsOpen(false);
              setAppMenuOpen(false);
              setPickerOpen((current) => {
                if (current) return false;
                setPickerRawInput("");
                setPickerQuery("");
                setPickerActiveIndex(-1);
                return true;
              });
            }}
          >
            <AddIcon />
          </button>
        </div>

        <div className="desktop-tab-bar__drag-area" data-tauri-drag-region="" aria-hidden="true" />

        <button
          ref={allTabsTriggerRef}
          type="button"
          className={`desktop-tab-bar__icon-btn desktop-tab-bar__all-tabs${allTabsOpen ? " is-selected" : ""}`}
          aria-label="全部标签页"
          data-tooltip="全部标签页"
          aria-haspopup="dialog"
          aria-expanded={allTabsOpen}
          onClick={() => {
            setPickerOpen(false);
            setAppMenuOpen(false);
            setAllTabsOpen((current) => !current);
          }}
        >
          <ChevronDownIcon />
        </button>

        {desktop && !isMacOS ? (
          <div className="desktop-tab-bar__window-controls">
            <button
              type="button"
              aria-label="最小化"
              onClick={() => {
                void runWindowAction("minimize");
              }}
            >
              {"\uE921"}
            </button>
            <button
              type="button"
              aria-label={maximized ? "还原" : "最大化"}
              onClick={() => {
                void runWindowAction("toggle-maximize");
              }}
            >
              {maximized ? "\uE923" : "\uE922"}
            </button>
            <button
              type="button"
              className="desktop-tab-bar__close-win"
              aria-label="关闭窗口"
              onClick={() => {
                void runWindowAction("close");
              }}
            >
              {"\uE8BB"}
            </button>
          </div>
        ) : null}
      </header>

      {pickerOpen
        ? createPortal(
            <div
              ref={pickerLayer.ref}
              className="desktop-project-picker"
              role="dialog"
              aria-label="新建或打开项目"
              onKeyDown={(event) => {
                if (pickerComposingRef.current || event.nativeEvent.isComposing) return;
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  if (!pickerRows.length) return;
                  const nextIndex =
                    event.key === "ArrowDown"
                      ? Math.min(pickerRows.length - 1, pickerActiveIndex + 1)
                      : pickerActiveIndex < 0
                        ? pickerRows.length - 1
                        : Math.max(0, pickerActiveIndex - 1);
                  setPickerActiveIndex(nextIndex);
                } else if (event.key === "Enter" && event.target === pickerInputRef.current) {
                  event.preventDefault();
                  const chosen = pickerRows[pickerActiveIndex < 0 ? 0 : pickerActiveIndex];
                  if (chosen !== undefined) handlePickerSelect(chosen);
                }
              }}
            >
              <div className="desktop-project-picker__field">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                  <circle cx="7" cy="7" r="5.25" />
                  <path d="m11 11 3.5 3.5" />
                </svg>
                <input
                  ref={pickerInputRef}
                  role="combobox"
                  aria-expanded="true"
                  aria-controls="desktop-picker-projects"
                  aria-label="搜索全部项目，或粘贴项目 ID 打开"
                  aria-activedescendant={
                    pickerActiveIndex >= 0 ? `desktop-picker-row-${pickerActiveIndex}` : undefined
                  }
                  placeholder="搜索全部项目，或粘贴项目 ID 打开"
                  value={pickerRawInput}
                  maxLength={8192}
                  onCompositionStart={() => {
                    pickerComposingRef.current = true;
                  }}
                  onCompositionEnd={(event) => {
                    pickerComposingRef.current = false;
                    const nextVal = event.currentTarget.value;
                    setPickerRawInput(nextVal);
                    setPickerQuery(nextVal.trim());
                  }}
                  onChange={(event) => {
                    setPickerRawInput(event.target.value);
                  }}
                />
                {pickerRawInput ? (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => {
                      pickerComposingRef.current = false;
                      setPickerRawInput("");
                      setPickerQuery("");
                      setPickerActiveIndex(-1);
                      pickerInputRef.current?.focus();
                    }}
                  >
                    ×
                  </button>
                ) : null}
              </div>

              <div className="desktop-project-picker__title">
                {pickerQuery ? "搜索结果" : "最近项目"}
              </div>

              <div
                ref={pickerListRef}
                id="desktop-picker-projects"
                className="desktop-project-picker__list"
                role="listbox"
                aria-label={pickerQuery ? "搜索结果" : "最近项目"}
              >
                {pickerRows.map((entry, idx) => {
                  const coverUrl = entry ? pickerCovers[entry.id] : undefined;
                  return (
                    <button
                      key={entry ? entry.id : "create-new"}
                      id={`desktop-picker-row-${idx}`}
                      type="button"
                      role="option"
                      aria-selected={idx === pickerActiveIndex}
                      tabIndex={-1}
                      className="desktop-project-picker__row"
                      title={entry?.name ?? "新建项目"}
                      disabled={busy}
                      onMouseDown={(event) => event.preventDefault()}
                      onMouseMove={() => setPickerActiveIndex(idx)}
                      onMouseLeave={() => setPickerActiveIndex(-1)}
                      onClick={() => handlePickerSelect(entry)}
                    >
                      <span className={`desktop-project-picker__cover${entry ? "" : " is-create"}`}>
                        {entry ? (
                          <PickerFallbackIcon />
                        ) : (
                          <svg width="20" height="20" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                            <path d="M3 10h14M10 3v14" />
                          </svg>
                        )}
                        {coverUrl ? (
                          <img
                            src={coverUrl}
                            alt=""
                            referrerPolicy="no-referrer"
                            onError={(event) => {
                              event.currentTarget.hidden = true;
                            }}
                          />
                        ) : null}
                      </span>
                      <span className="desktop-project-picker__name">
                        {entry ? entry.name : "新建项目"}
                      </span>
                    </button>
                  );
                })}
                {pickerQuery && pickerRows.length === 0 ? (
                  <div className="desktop-project-picker__message">无结果</div>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}

      {allTabsOpen
        ? createPortal(
            <section
              ref={allTabsLayer.ref}
              className="desktop-all-tabs-panel"
              aria-label="全部标签页"
            >
              <h2>全部标签页</h2>
              <div className={tabs.length === 0 ? "desktop-all-tabs-empty" : "desktop-all-tabs-list"}>
                {tabs.map((tab) => {
                  const selected = !homeActive && tab.id === activeTabId;
                  const status = sessionStates.get(tab.id);
                  return (
                    <div key={tab.id} className="desktop-all-tabs-row">
                      <button
                        type="button"
                        className="desktop-all-tabs-select"
                        aria-current={selected ? "page" : undefined}
                        disabled={busy}
                        onClick={() => {
                          setAllTabsOpen(false);
                          onSelectTab(tab.id);
                        }}
                      >
                        <ProjectGraphIcon size={18} active />
                        <span className="desktop-all-tabs-title">{tab.name}</span>
                        <ProjectSessionBadge status={status} />
                      </button>
                      <button
                        type="button"
                        className="desktop-all-tabs-close"
                        aria-label={`关闭 ${tab.name}`}
                        disabled={busy}
                        onClick={() => onCloseTab(tab.id)}
                      >
                        <CloseMediumIcon />
                      </button>
                    </div>
                  );
                })}
                {tabs.length === 0 ? (
                  <>
                    <ProjectGraphIcon size={24} active />
                    <p>未打开任何标签页</p>
                    <button
                      type="button"
                      className="desktop-all-tabs-new"
                      disabled={busy}
                      onClick={() => {
                        setAllTabsOpen(false);
                        onNewTab();
                      }}
                    >
                      新建项目
                    </button>
                  </>
                ) : null}
              </div>
            </section>,
            document.body,
          )
        : null}

      <CanvasContextMenu
        open={contextMenu !== null}
        position={contextMenu}
        onClose={() => setContextMenu(null)}
        items={[
          { id: "rename", label: "重命名", shortcut: "F2" },
          { id: "duplicate", label: "创建副本" },
          ...(onRefreshTab ? [{ id: "refresh", label: "刷新项目" }] : []),
          { id: "close", label: "关闭项目", separatorBefore: true },
          { id: "close-others", label: "关闭其他标签页", disabled: tabs.length <= 1 },
        ]}
        onSelect={(action) => {
          if (!contextMenu) return;
          if (action === "rename") setRenamingId(contextMenu.id);
          if (action === "duplicate") onDuplicateTab(contextMenu.id);
          if (action === "refresh") onRefreshTab?.(contextMenu.id);
          if (action === "close") onCloseTab(contextMenu.id);
          if (action === "close-others") onCloseOtherTabs(contextMenu.id);
        }}
      />

      <CanvasContextMenu
        open={appMenuOpen && appMenuPos !== null}
        position={appMenuPos}
        onClose={() => setAppMenuOpen(false)}
        items={[
          ...(onOpenSettings ? [{ id: "about", label: "关于无限画布" }] : []),
          { id: "home", label: "返回首页" },
          ...(onOpenSettings ? [{ id: "settings", label: "设置", separatorBefore: true }] : []),
          ...(desktop ? [{ id: "close-window", label: "关闭窗口", separatorBefore: true }] : []),
        ]}
        onSelect={(action) => {
          setAppMenuOpen(false);
          if (action === "about") onOpenSettings?.("about");
          if (action === "home") onGoHome();
          if (action === "settings") onOpenSettings?.("general");
          if (action === "close-window") void runWindowAction("close");
        }}
      />
    </>
  );
});
