/*
 * 生成页右上角操作条，以及那枚「筛选」按钮弹出的浮层。
 *
 * 实测规格（从右往左）：
 *   - 积分胶囊：高 28、圆角 6、内边距 0 6px 0 8px、gap 8；数字 12/20 字重 500、
 *     色 #009EFA；
 *   - 消息中心：28×28、圆角 6、内边距 6px、色 #fff；
 *   - 图标组：高 36、圆角 8、底 rgba(18,18,18,.6)、边框 1px rgba(255,255,255,.08)、
 *     内边距 4px 6px 4px 4px、gap 2px，并带 backdrop-filter: blur(20px)；
 *     组内三颗 28×28 的图标钮——搜索（圆角 8）、筛选（圆角 12）、资产库（圆角 12），
 *     搜索与筛选之间、筛选与资产库之间各有一道 0.7×12 的竖分隔线。
 *
 * ── 搜索的交互逻辑（对齐原站实测，2026-10-22）──────────────────────
 * 原站的搜索**不是**「一个图标按钮，点开换成另一个输入框」：
 *   - 容器常驻一个 `<input>`，收起态宽 4px（被容器裁掉，只露出放大镜）；
 *   - 容器靠 class 切换 `collapsed` → `expanded`，宽度从 28 过渡到 254
 *     （transition: width .2s cubic-bezier(.4,0,.2,1)）；
 *   - 展开时**整组左移**（不是覆盖）：同组的分隔线、筛选钮、资产库钮跟着
 *     重新排布，容器不会盖住它们；
 *   - 点放大镜或聚焦输入框都会展开；`maxlength=100`；
 *   - placeholder 14/400、色 rgba(229,233,250,.4)。
 *
 * 本地先前是「按钮 ↔ label+input」的整体替换：DOM 会重建，输入框拿不到
 * 焦点历史，展开时后面的按钮还留在原地（不重新排布），与原站不一致。
 * 这里改成同一套：input 常驻，容器用 data 属性切状态。
 *
 * 两处与原站不同，且是刻意的：
 *   1. 原站有「消息中心」铃铛，本项目没有通知子系统，不放一个点不动的铃铛；
 *   2. 原站那枚积分胶囊是 SaaS 的余额。本项目按供应商 API 计费，没有积分概念，
 *      所以那枚胶囊显示当前生效的供应商连接——位置、尺寸、字号、颜色都一样。
 *
 * ── 筛选浮层（对齐原站实测，2026-10-22 二次实测）────────────────────
 * 原站那枚「筛选」按钮弹出的浮层（`div.lv-popover-content.lv-popover-content-bl`）：
 *   - 280×621（max-width 350），底 #262626、圆角 12、描边 1px rgba(204,221,255,.08)、
 *     投影 rgba(0,0,0,.24) 0 8px 56px；字 12/16、色 rgba(246,247,255,.7)；
 *   - **往下弹**：触发器 rect [1365, 24, 28, 28]，浮层 rect [1364.5, 64, 280, 621.33]
 *     ——左边缘与触发器左边缘对齐（偏移 0，不是创作台其它浮层的 −16），
 *     触发器底边 52 与浮层顶边 64 之间留 12px；
 *   - 内容是四组加一条页脚：日期 / 创作 / 分类 / 编辑 / 清空全部；
 *     分组标题实测 12/12、色 rgba(255,255,255,.35)、内边距 12px 12px 8px。
 *
 * 本地先前把筛选做成按钮下方一条右对齐的三项列表（全部/图片/视频）：既没走
 * 共享锚定（浮层留在顶栏 DOM 里，祖先的 overflow 能裁它），方向与对齐也和
 * 原站不同。现在改成 portal + 共享锚定 hook，内容按原站的五块重建。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/Icon";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { JimengIcon } from "./JimengIcon";
import { emptyRecordFilter, hasRecordFilter, localCalendarDay, type CreateRecordFacet, type CreateRecordFilter } from "./createPageModel";
import { useCreateFloatingLayerAnchor, useDismissOnOutside } from "./useFloatingLayerAnchor";
import "./CreateTopBar.css";

export interface CreateTopBarProps {
  /** 记录搜索词；输入即过滤记录流。 */
  readonly search: string;
  readonly onSearchChange: (value: string) => void;
  readonly filter: CreateRecordFilter;
  readonly onFilterChange: (filter: CreateRecordFilter) => void;
  /** 打开资产库抽屉。 */
  readonly onOpenAssets: () => void;
  /** 资产库抽屉是否已打开（决定按钮的选中态）。 */
  readonly assetsOpen: boolean;
  /** 当前生效的供应商连接名；null = 尚未接入供应商。 */
  readonly providerName: string | null;
  readonly welcome?: boolean;
  readonly onOpenHistory?: (() => void) | undefined;
}

/** 浮层里的一行。 */
interface FilterEntry {
  readonly id: CreateRecordFacet | "favorite";
  readonly label: string;
}

/**
 * 筛选浮层的分组（原站实测：创作 / 分类 / 编辑，日期组另有一对日期框）。
 *
 * 图片、视频和本地收藏直接筛选创作记录。
 */
const FILTER_SECTIONS: readonly {
  readonly title: string;
  readonly facet: "kinds" | "edits" | "favorite";
  readonly entries: readonly FilterEntry[];
}[] = [
  {
    title: "创作",
    facet: "kinds",
    entries: [
      { id: "image", label: "图片" },
      { id: "video", label: "视频" },
      { id: "lip-sync", label: "对口型" },
      { id: "agent", label: "Agent 模式" },
      { id: "motion", label: "动作模仿" },
      { id: "audio", label: "音频" },
    ],
  },
  {
    title: "分类",
    facet: "favorite",
    entries: [{ id: "favorite", label: "收藏" }],
  },
  {
    title: "编辑",
    facet: "edits",
    entries: [
      { id: "ultra-hd", label: "超清" },
      { id: "frame-interpolation", label: "补帧" },
    ],
  },
];

const DATE_RANGES = [
  { days: 7, label: "最近一周" },
  { days: 30, label: "最近一个月" },
  { days: 90, label: "最近三个月" },
];

interface FilterPopoverProps {
  /** 浮层根节点的 ref：共享锚定 hook 量尺寸、贴位置都用它。 */
  readonly popoverRef: React.RefObject<HTMLDivElement | null>;
  readonly filter: CreateRecordFilter;
  readonly onFilterChange: (filter: CreateRecordFilter) => void;
}

/**
 * 筛选浮层本体。
 *
 * 结构对齐原站：四组（日期 / 创作 / 分类 / 编辑）加一条页脚「清空全部」。
 * 浮层挂在 document.body 上，位置由 `useFloatingLayerAnchor` 按视口算
 * （左边缘与触发器对齐、往下弹、留 12px 缝），不会被顶栏裁掉。
 */
function FilterPopover({
  popoverRef,
  filter,
  onFilterChange,
}: FilterPopoverProps): React.ReactElement {
  const hasFilter = hasRecordFilter(filter);
  const today = localCalendarDay(Date.now());

  function changeDate(key: "from" | "to", value: string) {
    if (key === "from" && value && filter.to && value > filter.to) onFilterChange({ ...filter, from: value, to: value });
    else if (key === "to" && value && filter.from && value < filter.from) onFilterChange({ ...filter, from: value, to: value });
    else onFilterChange({ ...filter, [key]: value });
  }

  /** 上下键在可用的条目之间移动焦点（role="menu" 的键盘约定）。 */
  const moveFocus = useCallback(
    (delta: number): void => {
      const layer = popoverRef.current;
      if (layer === null) return;
      const items = [...layer.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')].filter(
        (item) => !item.disabled,
      );
      if (items.length === 0) return;
      const active = document.activeElement;
      const current = active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
      const next =
        current === -1
          ? delta > 0
            ? 0
            : items.length - 1
          : (current + delta + items.length) % items.length;
      items[next]?.focus();
    },
    [popoverRef],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.target instanceof HTMLInputElement || event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    moveFocus(event.key === "ArrowDown" ? 1 : -1);
  };

  return (
    <div
      ref={popoverRef}
      role="menu"
      aria-label="筛选"
      tabIndex={-1}
      className="create-topbar__filter-popover"
      onKeyDown={handleKeyDown}
    >
      <div role="group" aria-label="日期" className="create-topbar__filter-section">
        <div className="create-topbar__filter-title" aria-hidden="true">
          日期
        </div>
        <div className="create-topbar__filter-range">
          <input type="date" aria-label="开始日期" className="create-topbar__filter-field" value={filter.from}
            onChange={event => changeDate("from", event.currentTarget.value)} />
          <span className="create-topbar__filter-range-sep" aria-hidden="true">
            -
          </span>
          <input type="date" aria-label="结束日期" className="create-topbar__filter-field" value={filter.to}
            onChange={event => changeDate("to", event.currentTarget.value)} />
        </div>
        {DATE_RANGES.map((range) => {
          const start = new Date();
          start.setDate(start.getDate() - range.days + 1);
          const from = localCalendarDay(start.getTime());
          const checked = filter.from === from && filter.to === today;
          return <button
            key={range.days}
            type="button"
            role="menuitemradio"
            aria-checked={checked}
            data-checked={checked ? "true" : "false"}
            className="create-topbar__filter-option"
            onClick={() => onFilterChange({ ...filter, from: checked ? "" : from, to: checked ? "" : today })}
          >
            <span
              className="create-topbar__filter-box create-topbar__filter-box--radio"
              aria-hidden="true"
            />
            <span className="create-topbar__filter-label">{range.label}</span>
          </button>;
        })}
      </div>

      {FILTER_SECTIONS.map((section) => (
        <div
          key={section.title}
          role="group"
          aria-label={section.title}
          className="create-topbar__filter-section"
        >
          <div className="create-topbar__filter-title" aria-hidden="true">
            {section.title}
          </div>
          {section.entries.map((entry) => {
            const group = section.facet;
            const checked = group === "favorite" ? filter.favorite : entry.id !== "favorite" && filter[group].includes(entry.id);
            return (
              <button
                key={entry.id}
                type="button"
                role="menuitemcheckbox"
                aria-checked={checked}
                data-checked={checked ? "true" : "false"}
                className="create-topbar__filter-option"
                onClick={() => {
                  const id = entry.id;
                  if (group === "favorite") onFilterChange({ ...filter, favorite: !filter.favorite });
                  else if (id !== "favorite") onFilterChange({
                    ...filter, [group]: checked ? filter[group].filter(value => value !== id) : [...filter[group], id],
                  });
                }}
              >
                <span className="create-topbar__filter-box" aria-hidden="true">
                  {checked ? <Icon name="check" size="2xs" aria-hidden="true" /> : null}
                </span>
                <span className="create-topbar__filter-label">{entry.label}</span>
              </button>
            );
          })}
        </div>
      ))}

      {/*
        页脚：清空全部。没有选中任何条件时是禁用态（原站实测就是禁用态），
        但仍留在无障碍树里，读屏用户能听到「当前没有可清空的筛选」。
      */}
      <div role="none" className="create-topbar__filter-footer">
        <button
          type="button"
          role="menuitem"
          aria-disabled={!hasFilter}
          className="create-topbar__filter-clear"
          onClick={() => {
            if (!hasFilter) return;
            onFilterChange(emptyRecordFilter);
          }}
        >
          清空全部
        </button>
      </div>
    </div>
  );
}

export function CreateTopBar({
  search,
  onSearchChange,
  filter,
  onFilterChange,
  onOpenAssets,
  assetsOpen,
  providerName,
  welcome = false,
  onOpenHistory,
}: CreateTopBarProps) {
  const [filterOpen, setFilterOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const filterTriggerRef = useRef<HTMLButtonElement>(null);
  const searchTriggerRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchBoxRef = useRef<HTMLDivElement>(null);

  /*
   * 点别处收回搜索（原站实测：展开后点页面其它地方，搜索框立刻收回）。
   *
   * 用 pointerdown 而不是 blur：
   *   - blur 在「输入框已聚焦时点放大镜」会先触发收起、再被 click 展开，中途闪一下；
   *   - pointerdown 还能覆盖「点了不可聚焦的元素」——那种情况 blur 根本不发生。
   */
  useEffect(() => {
    if (!searchOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Node && searchBoxRef.current?.contains(target)) return;
      setSearchOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [searchOpen]);

  /*
   * 筛选浮层的锚定：走共享 hook，与创作台其它浮层同一套规则。
   *
   * 这一个浮层有两条与默认不同的实测值：
   *   - `leftOffset: 0`：原站的筛选浮层左边缘与触发器左边缘对齐
   *     （触发器 1365 → 浮层 1364.5），不是创作台其它浮层那个 −16；
   *   - `gap: 12` + `preferAbove: false`：原站这枚浮层**往下**弹，
   *     触发器底边 52 与浮层顶边 64 之间留 12px。
   */
  const { ref: filterPopoverRef, layerId } = useCreateFloatingLayerAnchor<HTMLDivElement>({
    open: filterOpen,
    anchorRef: filterTriggerRef,
    minWidth: 280,
    maxHeight: 630,
    leftOffset: 0,
    gap: 12,
    preferAbove: false,
  });
  /* 点外部关闭：浮层与触发器都在 document.body 之外的 DOM 里，交给共享 hook。 */
  useDismissOnOutside(
    filterOpen,
    filterPopoverRef,
    filterTriggerRef,
    () => setFilterOpen(false),
    layerId,
  );

  /* 展开后把焦点交给输入框，否则用户还得再点一次。 */
  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  /* 浮层打开时把焦点收进来，键盘用户可以直接用上下键走条目。 */
  useEffect(() => {
    if (filterOpen) filterPopoverRef.current?.focus();
  }, [filterOpen, filterPopoverRef]);

  /*
   * Esc 关掉筛选浮层：交给全应用唯一的仲裁器（`escapeArbiter`）。
   *
   * 浮层是最上层，Esc 归它；但仲裁器保证**一次按键只关一层**。
   */
  useEscapeHandler(
    {
      canHandle: () => filterOpen,
      handle: () => setFilterOpen(false),
    },
    filterOpen,
  );

  if (welcome) return <div className="create-topbar">
    <button className="seedream55-top-action" type="button" aria-expanded={assetsOpen} onClick={onOpenAssets}>
      <JimengIcon name="assets" />资产库
    </button>
    {onOpenHistory && <button className="seedream55-top-action" type="button" onClick={onOpenHistory}>
      <Icon name="clock" size="xs" />生成记录
    </button>}
    <div className="create-topbar__provider">
      <span className="create-topbar__provider-name">{providerName ?? "未接入供应商"}</span>
    </div>
  </div>;

  return (
    <div className="create-topbar">
      <div className="create-topbar__group" role="group" aria-label="生成记录工具">
        <div
          className="create-topbar__search-box"
          ref={searchBoxRef}
        >
          <button
            ref={searchTriggerRef}
            type="button"
            className="create-topbar__icon-button"
            aria-label="展开搜索"
            aria-expanded={searchOpen}
            data-active={search.trim() ? "true" : "false"}
            onClick={() => {
              if (searchOpen) searchInputRef.current?.focus();
              else setSearchOpen(true);
            }}
          >
            <JimengIcon name="search" />
          </button>
          {searchOpen && <input
            ref={searchInputRef}
            type="text"
            name="create-search"
            value={search}
            placeholder="搜索"
            aria-label="搜索"
            maxLength={100}
            onChange={(event) => onSearchChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.stopPropagation();
                onSearchChange("");
                setSearchOpen(false);
                searchTriggerRef.current?.focus();
              }
            }}
          />}
        </div>

        <span className="create-topbar__separator" aria-hidden="true" />

        <div className="create-topbar__filter">
          <button
            ref={filterTriggerRef}
            type="button"
            className="create-topbar__icon-button"
            aria-label="筛选"
            aria-haspopup="menu"
            aria-expanded={filterOpen}
            data-active={hasRecordFilter(filter) ? "true" : "false"}
            onClick={() => setFilterOpen((open) => !open)}
          >
            <JimengIcon name="filter" />
          </button>
        </div>

        <span className="create-topbar__separator" aria-hidden="true" />

        <button
          type="button"
          className="create-topbar__icon-button"
          aria-label="资产库"
          aria-expanded={assetsOpen}
          data-active={assetsOpen ? "true" : "false"}
          onClick={onOpenAssets}
        >
          <JimengIcon name="assets" />
        </button>
      </div>

      {/*
        积分位：原站放余额，这里放当前供应商连接。
        形状、字号、颜色都对齐原站那枚胶囊，未接入供应商时显示提示而不是数字。
      */}
      <div className="create-topbar__provider">
        <span className="create-topbar__provider-name">{providerName ?? "未接入供应商"}</span>
      </div>

      {filterOpen
        ? createPortal(
            <FilterPopover
              popoverRef={filterPopoverRef}
              filter={filter}
              onFilterChange={onFilterChange}
            />,
            document.body,
          )
        : null}
    </div>
  );
}
