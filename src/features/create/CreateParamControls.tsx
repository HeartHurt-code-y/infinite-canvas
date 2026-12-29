import { useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useDismissOnOutside, useCreateFloatingLayerAnchor } from "./useFloatingLayerAnchor";
import type { ModelParameterCapability, ModelParameterValue } from "../../lib/modelCapabilities";
import type { ParameterGroup } from "./createModel";

const EXTEND_COUNT_GROUPS: readonly ParameterGroup[] = [{
  id: "count", title: "选择生成数量",
  capabilities: [{ key: "count", type: "integer", label: "数量", defaultValue: 1, order: 0, optional: false, requiresNoMedia: false,
    options: [1, 2, 3, 4].map(value => ({ value, label: String(value) })) }],
}];

export function CreateExtendControls({ seconds, choices, count, disabled, onSeconds, onCount }: {
  readonly seconds: number;
  readonly choices: readonly number[];
  readonly count: number;
  readonly disabled: boolean;
  readonly onSeconds: (seconds: number) => void;
  readonly onCount: (count: number) => void;
}) {
  const inline = useRef<HTMLButtonElement>(null);
  const toolbar = useRef<HTMLButtonElement>(null);
  const numberField = useRef<HTMLInputElement>(null);
  const [anchor, setAnchor] = useState<"inline" | "toolbar" | null>(null);
  const min = choices[0] ?? seconds;
  const max = choices.at(-1) ?? seconds;
  const ticks = choices.filter(value => value === min || value === max || value % 5 === 0);
  const updateSlider = (value: number) => {
    onSeconds(choices.reduce((closest, candidate) =>
      Math.abs(candidate - value) < Math.abs(closest - value) ? candidate : closest, min));
  };
  const commitNumber = () => {
    const input = numberField.current;
    if (!input) return;
    if (choices.includes(input.valueAsNumber)) onSeconds(input.valueAsNumber);
    else input.value = String(seconds);
  };
  const durationTrigger = (place: "inline" | "toolbar") =>
    <button type="button" ref={place === "inline" ? inline : toolbar} disabled={disabled || choices.length === 0}
      aria-label={place === "inline" ? `提示词中的延长时长 ${seconds} 秒` : `延长时长 ${seconds} 秒`}
      aria-haspopup="dialog" aria-expanded={anchor === place} onClick={() => {
        if (anchor === place) commitNumber();
        setAnchor(current => current === place ? null : place);
      }}>
      {seconds}s
    </button>;

  return <div className="create-tool-extend">
    <div className="create-tool-extend-preamble">
      参考 <span>视频1</span> 的内容，延长视频 {durationTrigger("inline")}：
    </div>
    <div className="create-tool-inline">
      <span aria-label="画幅跟随原片，分辨率 720P">自动 · 720P</span>
      {disabled ? <button type="button" disabled>{count}个</button> :
        <CreateParamControl ariaLabel={`选择生成数量: ${count}`} summary={`${count}个`}
          groups={EXTEND_COUNT_GROUPS} values={{ count }} onChange={(_, value) => onCount(Number(value))} />}
      {durationTrigger("toolbar")}
    </div>
    <CreatePopover open={anchor !== null && !disabled} onClose={() => { commitNumber(); setAnchor(null); }}
      anchorRef={anchor === "inline" ? inline : toolbar} ariaLabel="选择视频生成时长" minWidth={336}>
      <div className="create-popover__title">选择视频生成时长</div>
      <div className="create-tool-extend-duration">
        <input type="range" aria-label="时长" min={min} max={max} step={1} value={seconds}
          onChange={event => updateSlider(event.currentTarget.valueAsNumber)} />
        <div className="create-tool-extend-ticks">
          {ticks.map(value => <button type="button" key={value} className="create-radio"
            aria-label={`${value} 秒`} aria-pressed={seconds === value} onClick={() => onSeconds(value)}>{value}</button>)}
        </div>
        <label><input key={seconds} ref={numberField} type="number" inputMode="numeric" aria-label={`${min}–${max} 秒`}
          min={min} max={max} step={1} defaultValue={seconds}
          onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); } }}
          onBlur={commitNumber} /> 秒</label>
      </div>
    </CreatePopover>
  </div>;
}

/**
 * 创作台的浮层面板（参数面板 / 时长面板）。
 *
 * 挂在 document.body 上、按视口定位、朝触发器上方弹出——与原站一致：
 * 浮坞贴底，参数面板必须向上开，否则会被视口底边切掉。
 *
 * 面板顶边由**实测高度**推出（面板底边贴触发器顶边上方 8px），
 * 不是拿高度上限顶上去——那样面板会飘离触发器。
 */
export function CreatePopover({
  open,
  onClose,
  anchorRef,
  preferAbove = true,
  minWidth = 256,
  className,
  ariaLabel,
  children,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly anchorRef: React.RefObject<HTMLElement | null>;
  readonly preferAbove?: boolean;
  readonly minWidth?: number;
  readonly className?: string;
  readonly ariaLabel?: string;
  readonly children: ReactNode;
}) {
  const { ref: panelRef, layerId } = useCreateFloatingLayerAnchor<HTMLDivElement>({
    open,
    anchorRef,
    preferAbove,
    minWidth,
    maxHeight: 420,
  });
  useDismissOnOutside(open, panelRef, anchorRef, onClose, layerId);

  if (!open) return null;
  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label={ariaLabel}
      className={className ?? "create-popover"}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}

/**
 * 一组参数的单选组：与原站参数面板一致，选项排成可换行的胶囊。
 *
 * **数量组例外（仅图片档）**：原站图片档把「生成数量」做成工具条上**独立**的
 * 一个按钮（实测：触发器 55×32、文案「2张」，浮层 320×97 / 圆角 16 / 内边距 16，
 * 里面是一排 8 个 34×36 的数字磁贴，**没有分组标题**）。
 * 但视频档的「选择生成数量」仍是参数面板里的一个普通分组（胶囊排布）。
 * 所以磁贴排布只在「这一组就是数量、且独占一个面板」时启用。
 */
function ParameterGroupView({
  group,
  values,
  onChange,
  tiles = false,
}: {
  readonly group: ParameterGroup;
  readonly values: Readonly<Record<string, ModelParameterValue>>;
  readonly onChange: (key: string, value: ModelParameterValue) => void;
  readonly tiles?: boolean;
}) {
  if (tiles && group.id === "count") {
    return (
      <div className="create-popover__group create-popover__group--tiles">
        {group.capabilities.map((capability: ModelParameterCapability) => {
          const current = values[capability.key] ?? capability.defaultValue;
          return (
            <div key={capability.key} className="create-radio-group__row" role="radiogroup">
              {capability.options.map((option) => (
                <button
                  key={`${capability.key}-${String(option.value)}`}
                  type="button"
                  role="radio"
                  aria-checked={option.value === current}
                  className="create-radio create-radio--tile"
                  onClick={() => onChange(capability.key, option.value)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="create-popover__group">
      <div className="create-popover__title">{group.title}</div>
      <div className="create-radio-group" role="radiogroup" aria-label={group.title}>
        {group.capabilities.map((capability: ModelParameterCapability) => {
          const current = values[capability.key] ?? capability.defaultValue;
          const known = capability.options.some((option) => option.value === current);
          return (
            <span key={capability.key} className="create-radio-group__row">
              {known ? null : (
                <button
                  type="button"
                  className="create-radio create-radio--current"
                  disabled
                  title="当前值不在该模型的可选范围内"
                >
                  {String(current)}（当前值）
                </button>
              )}
              {capability.options.map((option) => (
                <button
                  key={`${capability.key}-${String(option.value)}`}
                  type="button"
                  role="radio"
                  aria-checked={option.value === current}
                  className="create-radio"
                  onClick={() => onChange(capability.key, option.value)}
                >
                  {option.label}
                </button>
              ))}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 参数控件：触发按钮显示当前取值摘要，点开是分组参数面板。
 *
 * 摘要文案对应原站的「16:9 480P 1」——比例、分辨率、数量依次排开；
 * 某项没有取值就不占位（换模型后旧的键会自然消失）。
 */
export function CreateParamControl({
  ariaLabel,
  summary,
  icon,
  groups,
  values,
  onChange,
  emptyHint,
  panelMinWidth,
}: {
  readonly ariaLabel: string;
  /** 按钮文案；数组按段渲染，段与段之间插原站那个 3×3 圆点分隔。 */
  readonly summary: string | readonly string[];
  /**
   * 前置图标。
   *
   * 原站的参数/数量按钮都是「图标在前、文字在后」且**没有下拉箭头**：
   *   · 参数按钮：16×16 画框图标 + 「智能比例」+ 圆点 + 「2K」
   *   · 数量按钮：1em 叠图图标 + 「2张」
   * 所以这里不再渲染尾部的 caret。
   */
  readonly icon?: ReactNode;
  readonly groups: readonly ParameterGroup[];
  readonly values: Readonly<Record<string, ModelParameterValue>>;
  readonly onChange: (key: string, value: ModelParameterValue) => void;
  readonly emptyHint?: string;
  /**
   * 面板最小宽度。
   *
   * 原站实测：参数面板 336 宽（视频档 `16:9 480P 1` 那块），
   * 数量面板 320 宽（图片档「2张」那块）。
   */
  readonly panelMinWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (groups.length === 0 && !emptyHint) return null;

  const parts = typeof summary === "string" ? [summary] : summary;

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className="create-param-button"
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((previous) => !previous)}
      >
        {icon}
        {parts.map((part, index) => (
          <span key={`${part}-${index}`} className="create-param-button__part">
            {index > 0 ? (
              <span className="create-param-button__divider" aria-hidden="true" />
            ) : null}
            {part}
          </span>
        ))}
      </button>
      <CreatePopover
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={triggerRef}
        ariaLabel={ariaLabel}
        {...(panelMinWidth === undefined ? {} : { minWidth: panelMinWidth })}
      >
        {groups.length === 0 ? (
          <div className="create-popover__title">{emptyHint ?? "该模型没有可调参数"}</div>
        ) : (
          groups.map((group) => (
            <ParameterGroupView
              key={group.id}
              group={group}
              values={values}
              onChange={onChange}
              tiles={groups.length === 1}
            />
          ))
        )}
      </CreatePopover>
    </>
  );
}
