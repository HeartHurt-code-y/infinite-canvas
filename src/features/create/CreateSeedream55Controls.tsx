import { useId, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../components/Icon";
import { CreatePopover } from "./CreateParamControls";
import { JimengIcon } from "./JimengIcon";
import { CREATE_ASPECT_RATIOS } from "./createModel";
import { seedream55Pixels, seedream55SizeError, type Seedream55Settings } from "./createSeedream55";

function Setting({ label, summary, icon, width, children }: {
  label: string; summary: ReactNode; icon: ReactNode; width: number; children: ReactNode;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return <>
    <button ref={anchor} className="create-param-button" type="button" aria-label={label}
      aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(value => !value)}
      onKeyDown={event => {
        if (event.key === "Escape" && open && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }}>
      {icon}{summary}
    </button>
    <CreatePopover open={open} onClose={() => setOpen(false)} anchorRef={anchor}
      minWidth={width} ariaLabel={label}>
      {children}
    </CreatePopover>
  </>;
}

function Choices<T extends string | number>({ label, value, items, onChange, className = "" }: {
  label: string; value: T; items: readonly { id: T; label: ReactNode; disabled?: boolean }[];
  onChange: (choice: T) => void; className?: string;
}) {
  const name = useId();
  return <div className="create-popover__group">
    <div className="create-popover__title">{label}</div>
    <div className={`seedream55-choices ${className}`} role="radiogroup" aria-label={label}>
      {items.map(item => <label key={item.id} className="seedream55-choice">
        <input type="radio" name={name} checked={value === item.id} disabled={item.disabled}
          onChange={() => onChange(item.id)} />
        <span>{item.label}</span>
      </label>)}
    </div>
  </div>;
}

const backgrounds = [
  { id: "auto", label: "自动" }, { id: "opaque", label: "保留背景" },
  { id: "transparent", label: "透明背景" },
] as const;

export function CreateSeedream55Controls({ settings, onChange, atlas = false }: {
  settings: Seedream55Settings; onChange: (settings: Seedream55Settings) => void; atlas?: boolean;
}) {
  const invalid = seedream55SizeError(settings, atlas);
  const errorId = useId();
  const [presetWidth, presetHeight] = seedream55Pixels(settings, atlas);
  const automatic = settings.ratio === "auto";
  const fixedSizes = automatic || atlas;
  const width = settings.custom ? settings.width : String(presetWidth);
  const height = settings.custom ? settings.height : String(presetHeight);
  const editSize = (axis: "width" | "height", raw: string) => {
    const next = { ...settings, custom: true, width, height, [axis]: raw };
    if (settings.locked && raw !== "" && Number(raw) > 0) {
      const ratio = presetWidth / presetHeight;
      if (axis === "width") next.height = String(Math.max(1, Math.round(Number(raw) / ratio)));
      else next.width = String(Math.max(1, Math.round(Number(raw) * ratio)));
    }
    onChange(next);
  };
  return <>
    <Setting label="生成参数" width={486} icon={<JimengIcon name="paramsFrame" />} summary={<>
      <span>{automatic ? (atlas ? "1:1" : "智能比例") : settings.ratio}</span>
      <span className="create-param-button__divider" aria-hidden="true" />
      <span data-tooltip={settings.custom && width && height ? `${width}×${height}` : undefined}>
        {settings.custom ? "自定义" : settings.tier}
      </span>
    </>}>
      <Choices label="画面比例" value={atlas && automatic ? "1:1" : settings.ratio} items={CREATE_ASPECT_RATIOS.filter(item => !atlas || item.id !== "auto").map(item => ({
        ...item,
        label: <><span className="seedream55-ratio-icon" style={{
          aspectRatio: item.id === "auto" ? "1" : item.id.replace(":", "/"),
        }}>{item.id === "auto" ? "✦" : ""}</span><span>{item.label}</span></>,
      }))} className="seedream55-ratios" onChange={ratio =>
        onChange({ ...settings, ratio, locked: true, custom: false })} />
      <Choices<"1.5K" | "2K" | "custom"> label="分辨率"
        value={settings.custom ? "custom" : settings.tier}
        items={[{ id: "1.5K", label: "1.5K" }, { id: "2K", label: "2K" },
          { id: "custom", label: "自定义", disabled: fixedSizes }]}
        onChange={tier => onChange(tier === "custom"
          ? { ...settings, custom: true, width, height }
          : { ...settings, tier, custom: false })} />
      <div className="create-popover__group">
        <div className="create-popover__title">尺寸</div>
        <div className="seedream55-dimensions">
          <label>W <input aria-label="宽度" type="number" step={1} min={1} disabled={fixedSizes}
            value={width} aria-invalid={!!invalid} aria-describedby={invalid ? errorId : undefined}
            onChange={event => editSize("width", event.currentTarget.value)} /></label>
          <button className="create-param-button" type="button" aria-label="约束比例"
            disabled={fixedSizes} aria-pressed={!fixedSizes && settings.locked}
            onClick={() => onChange({ ...settings, locked: !settings.locked })}>
            <Icon name="link-simple" size="xs" aria-hidden="true" />
          </button>
          <label>H <input aria-label="高度" type="number" step={1} min={1} disabled={fixedSizes}
            value={height} aria-invalid={!!invalid} aria-describedby={invalid ? errorId : undefined}
            onChange={event => editSize("height", event.currentTarget.value)} /></label>
          <span>PX</span>
        </div>
        {invalid && <div className="seedream55-size-error" id={errorId} role="status">{invalid}</div>}
      </div>
    </Setting>
    <Setting label={`选择生成数量: ${settings.count}`} summary={`${settings.count}张`}
      width={320} icon={<JimengIcon name="countStack" />}>
      <Choices label="选择生成数量" className="seedream55-count" value={settings.count}
        items={Array.from({ length: 8 }, (_, i) => ({ id: i + 1, label: i + 1 }))}
        onChange={count => onChange({ ...settings, count })} />
    </Setting>
    <Setting label="背景设置" width={268} icon={<Icon name="image-square" size="xs" />}
      summary={settings.background === "auto" ? "背景设置" : backgrounds.find(item => item.id === settings.background)?.label}>
      <Choices label="背景" value={settings.background} items={backgrounds}
        onChange={background => onChange({ ...settings, background })} />
    </Setting>
  </>;
}
