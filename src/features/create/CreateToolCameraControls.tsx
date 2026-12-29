import { useEffect, useId, useState, type Dispatch, type SetStateAction } from "react";
import { CREATE_RELIGHT_BRIGHTNESSES, RELIGHT_DIRECTIONS, RELIGHT_DIRECTION_BUTTONS, isRearLight, lightDirectionLabel } from "../../lib/imageRelight";
import { MULTI_ANGLE_PRESETS, multiAnglePreset, type MultiAngleSettings } from "../../lib/multiAngle";
import { CanvasMultiAngleScene, type MultiAngleOrientation } from "../workspace/CanvasMultiAngleScene";
import { CanvasRelightScene } from "../workspace/CanvasRelightScene";
import type { ToolOptions } from "./createToolJobs";
import "../workspace/CanvasMultiAngleEditor.css";
import "../workspace/CanvasRelightEditor.css";

type Controls = {
  readonly src: string;
  readonly options: ToolOptions;
  readonly disabled: boolean;
  readonly onChange: Dispatch<SetStateAction<ToolOptions>>;
};

export const CREATE_LIGHT_DEFAULTS = {
  lightDirection: "front", lightAngles: undefined, brightness: 50, color: "#ffffff", lightDiffusion: "soft", rimDirection: undefined,
} as const;

const LIGHT_PRESETS = [
  ["落日余晖", "front-left", "#e2662f", 60, "soft"],
  ["伦勃朗光", "high-front-left", "#ffffff", 50, "hard"],
  ["暗调侧影", "high-left", "#ffffff", 30, "hard"],
  ["花样年华", "front-right", "#b27813", 30, "hard"],
  ["赛博朋克", "high-front-left", "#bf00ff", 30, "hard"],
  ["轮廓光", "back-left", "#ffffff", 40, "hard"],
  ["蓝调逆光", "high-back-left", "#3d74b8", 40, "hard"],
  ["逆光绿影", "back", "#2e9e6b", 60, "hard"],
  ["过曝胶片", "high-front", "#ffffff", 100, "soft"],
  ["诺兰冷灰", "high-front", "#9bb1c7", 50, "hard"],
] as const satisfies readonly (readonly [string, ToolOptions["lightDirection"], string, ToolOptions["brightness"], ToolOptions["lightDiffusion"]])[];

const RESULT_ANGLE_PRESETS = [
  ["左上", 315, 30], ["俯视", 0, 60], ["右上", 45, 30],
  ["左视", 270, 0], ["正视", 0, 0], ["右视", 90, 0],
  ["左下", 315, -30], ["仰视", 0, -30], ["右下", 45, -30],
] as const;

export function CreateToolAngles({ src, options, disabled, onChange, fromResult = false }: Controls & { readonly fromResult?: boolean }) {
  const [preview, setPreview] = useState<MultiAngleOrientation | null>(null);
  const settings: MultiAngleSettings = {
    version: 1, rotation: options.rotation, tilt: options.tilt, scale: options.cameraScale ?? 50,
    isWideAngle: options.wideAngle ?? false, promptEnabled: !!options.prompt.trim(), prompt: options.prompt,
  };
  const changeAngle = (orientation: MultiAngleOrientation) => onChange(state => ({
    ...state, rotation: orientation.rotation,
    tilt: fromResult ? Math.max(-30, Math.min(60, orientation.tilt)) : orientation.tilt,
  }));
  return <div className="create-tool-camera">
    <CanvasMultiAngleScene src={src} settings={settings} preview={preview} disabled={disabled} onPreview={setPreview}
      onChange={changeAngle} />
    <div className="create-tool-range">
      {fromResult ? <fieldset className="create-tool-ratios"><legend>摄像机方位</legend>
        {RESULT_ANGLE_PRESETS.map(([label, rotation, tilt]) => <button key={label} type="button" disabled={disabled}
          aria-pressed={settings.rotation === rotation && settings.tilt === tilt}
          onClick={() => changeAngle({ rotation, tilt })}>{label}</button>)}
        <button type="button" disabled={disabled} onClick={() => onChange(state => ({
          ...state, rotation: 315, tilt: 30, cameraScale: 50, wideAngle: false,
        }))}>重置参数</button>
      </fieldset> : <label>视角预设<select value={multiAnglePreset(settings)} disabled={disabled} onChange={event => {
        const selected = MULTI_ANGLE_PRESETS.find(item => item.key === event.target.value)?.values;
        if (selected) onChange(state => ({ ...state, rotation: selected.rotation, tilt: selected.tilt,
          cameraScale: selected.scale, wideAngle: "isWideAngle" in selected, prompt: selected.prompt }));
      }}>{MULTI_ANGLE_PRESETS.map(preset => <option key={preset.key} value={preset.key}>{preset.label}</option>)}</select></label>}
      <label>水平角度 · {settings.rotation}°<input type="range" min={0} max={345} step={15} disabled={disabled} value={settings.rotation}
        onChange={event => onChange({ ...options, rotation: event.target.valueAsNumber })} /></label>
      <label>俯仰角度 · {settings.tilt}°<input type="range" min={fromResult ? -30 : -90} max={fromResult ? 60 : 90} step={15} disabled={disabled} value={settings.tilt}
        onChange={event => onChange({ ...options, tilt: event.target.valueAsNumber })} /></label>
      <label>景别缩放 · {settings.scale / 10}<input type="range" min={0} max={100} step={5} disabled={disabled} value={settings.scale}
        onChange={event => onChange({ ...options, cameraScale: event.target.valueAsNumber })} /></label>
      <button type="button" aria-pressed={settings.isWideAngle} disabled={disabled} onClick={() => onChange(state => ({ ...state, wideAngle: !state.wideAngle }))}>广角</button>
    </div>
  </div>;
}

export function CreateToolLights({ src, options, disabled, onChange }: Controls) {
  const [source, setSource] = useState<{ src: string; image: HTMLImageElement }>();
  const [colorDraft, setColorDraft] = useState<string>();
  const diffusionName = useId();
  useEffect(() => {
    let active = true;
    const image = new Image();
    image.src = src;
    void image.decode().then(() => { if (active) setSource({ src, image }); }, () => {});
    return () => { active = false; };
  }, [src]);
  const changeDirection = (direction: ToolOptions["lightDirection"]) => onChange(state => ({
    ...state, lightDirection: direction, lightAngles: undefined, ...(isRearLight(direction) ? { rimDirection: undefined } : {}),
  }));
  const isDefault = options.lightDirection === CREATE_LIGHT_DEFAULTS.lightDirection
    && options.brightness === CREATE_LIGHT_DEFAULTS.brightness && options.color === CREATE_LIGHT_DEFAULTS.color
    && options.lightDiffusion === CREATE_LIGHT_DEFAULTS.lightDiffusion && !options.rimDirection && !options.lightAngles;
  const changeColor = (color: string) => {
    const hex = color.replace(/^#/, "");
    setColorDraft(hex);
    if (/^[0-9a-f]{6}$/i.test(hex)) onChange(state => ({ ...state, color: `#${hex.toLowerCase()}` }));
  };
  return <div className="create-tool-camera create-tool-light-editor">
    <CanvasRelightScene image={source?.src === src ? source.image : undefined} settings={{ version: 1, prompt: options.prompt,
      direction: options.lightDirection, angles: options.lightAngles, brightness: options.brightness, color: options.color, diffusion: options.lightDiffusion,
      rimDirection: options.rimDirection }}
      disabled={disabled} onDirection={changeDirection} onKeyPosition={(lightDirection, lightAngles) => onChange(state => ({
        ...state, lightDirection, lightAngles, ...(isRearLight(lightDirection) ? { rimDirection: undefined } : {}),
      }))} onRimDirection={rimDirection => onChange(state => ({
        ...state, lightDirection: isRearLight(state.lightDirection) ? "front" : state.lightDirection, rimDirection,
      }))} />
    <div className="create-tool-light-presets" role="group" aria-label="灯光预设">
      <strong>灯光预设</strong>
      {LIGHT_PRESETS.map(([name, lightDirection, color, brightness, lightDiffusion], index) => <button type="button" key={name} disabled={disabled}
        aria-pressed={!options.rimDirection && !options.lightAngles && options.lightDirection === lightDirection && options.color === color
          && options.brightness === brightness && options.lightDiffusion === lightDiffusion}
        onClick={() => {
          setColorDraft(undefined);
          onChange(state => ({ ...state, lightDirection, lightAngles: undefined, color, brightness, lightDiffusion, rimDirection: undefined }));
        }}>
          <img src={`/create-tools/relight-presets/${String(index + 1).padStart(2, "0")}.webp`} alt="" />
          <span>{name}</span>
        </button>)}
    </div>
    <div className="create-tool-light-settings" role="group" aria-label="光源设置">
      <div className="create-tool-inline create-tool-light-heading">
        <strong>光源设置</strong>
        <button type="button" disabled={disabled || isDefault} data-tooltip={isDefault ? "灯光已是默认状态" : undefined}
          onClick={() => {
            setColorDraft(undefined);
            onChange(state => ({ ...state, ...CREATE_LIGHT_DEFAULTS }));
          }}>重置</button>
      </div>
      <div className="create-tool-light-directions" role="group" aria-label="方位">
        <span>方位</span>
        {RELIGHT_DIRECTION_BUTTONS.map(direction => <button type="button" key={direction} disabled={disabled}
          aria-pressed={!options.lightAngles && options.lightDirection === direction} onClick={() => changeDirection(direction)}>{lightDirectionLabel(direction)}</button>)}
        <select aria-label="光源方向" value={options.lightDirection} disabled={disabled}
          onChange={event => changeDirection(event.currentTarget.value as ToolOptions["lightDirection"])}>
          {RELIGHT_DIRECTIONS.map(value => <option key={value} value={value}>{lightDirectionLabel(value)}</option>)}
        </select>
      </div>
      <div className="create-tool-inline">
        <span>颜色</span>
        <input type="color" aria-label="选择灯光颜色" value={options.color} disabled={disabled}
          onChange={event => onChange(state => ({ ...state, color: event.target.value }))} />
        <label className="create-tool-light-hex">#<input aria-label="颜色" spellCheck={false} maxLength={7}
          value={colorDraft ?? options.color.slice(1).toUpperCase()} disabled={disabled}
          onChange={event => changeColor(event.currentTarget.value)} onBlur={() => setColorDraft(undefined)}
          onKeyDown={event => { if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur(); }} /></label>
      </div>
      <label className="create-tool-light-brightness">亮度
        <input aria-label="亮度" type="range" min={0} max={CREATE_RELIGHT_BRIGHTNESSES.length - 1}
          value={CREATE_RELIGHT_BRIGHTNESSES.indexOf(options.brightness)} disabled={disabled} aria-valuetext={`${options.brightness}%`}
          onChange={event => {
            const brightness = CREATE_RELIGHT_BRIGHTNESSES[event.currentTarget.valueAsNumber];
            if (brightness !== undefined) onChange(state => ({ ...state, brightness }));
          }} />
        <span aria-hidden="true">{options.brightness}%</span>
      </label>
      <div className="create-tool-light-diffusion" role="radiogroup" aria-label="漫反射">
        <span>漫反射</span>
        {([["hard", "硬光"], ["soft", "柔光"]] as const).map(([lightDiffusion, label]) =>
          <label key={lightDiffusion}><input type="radio" name={diffusionName} checked={options.lightDiffusion === lightDiffusion}
            disabled={disabled} onChange={() => onChange(state => ({ ...state, lightDiffusion }))} />{label}</label>)}
      </div>
    </div>
  </div>;
}
