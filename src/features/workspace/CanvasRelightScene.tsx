import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { PerspectiveCamera, Raycaster, Sphere, Vector2, Vector3 } from "three";
import {
  lightDirectionAngles, lightDirectionLabel, RELIGHT_DIRECTIONS, RIM_LIGHT_DIRECTIONS,
  type LightDirection, type RelightAngles, type RelightSettings, type RimLightDirection,
} from "../../lib/imageRelight";

const SIZE = 200;
const RADIUS = 6;
const ORIGIN = new Vector3();
const SPHERE = new Sphere(ORIGIN, RADIUS);
type View = "perspective" | "front";
type Light = "key" | "rim";

function spherePoint(azimuth: number, elevation: number): Vector3 {
  const az = azimuth * Math.PI / 180;
  const el = elevation * Math.PI / 180;
  return new Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)).multiplyScalar(RADIUS);
}

function directionPoint(direction: LightDirection): Vector3 {
  const { azimuth, elevation } = lightDirectionAngles(direction);
  return spherePoint(azimuth, elevation);
}

const DIRECTION_POINTS = RELIGHT_DIRECTIONS.map(direction => ({ direction, point: directionPoint(direction) }));
const GRID = [
  ...[-35, 0, 35].map(el => Array.from({ length: 73 }, (_, i) => spherePoint(i * 5, el))),
  ...Array.from({ length: 8 }, (_, i) => Array.from({ length: 37 }, (_, j) => spherePoint(i * 45, j * 5 - 90))),
];

function project(point: Vector3, camera: PerspectiveCamera) {
  const projected = point.clone().project(camera);
  return { x: (projected.x + 1) * SIZE / 2, y: (1 - projected.y) * SIZE / 2 };
}

function projection(view: View) {
  const camera = new PerspectiveCamera(50, 1, 0.1, 50);
  if (view === "perspective") camera.position.set(11, 8, 10);
  else camera.position.set(0, 1, 15);
  camera.lookAt(ORIGIN);
  camera.updateMatrixWorld();
  const radius = SIZE / (2 * Math.tan(camera.fov * Math.PI / 360)) * RADIUS
    / Math.sqrt(camera.position.lengthSq() - RADIUS * RADIUS);
  return { camera, radius, grid: GRID.map(line => line.map(point => project(point, camera))) };
}

function nearestDirection(point: Vector3, light: Light): LightDirection {
  let closest: LightDirection = light === "key" ? "front" : "back";
  let score = -Infinity;
  for (const item of DIRECTION_POINTS) {
    if (light === "rim" && !RIM_LIGHT_DIRECTIONS.some(direction => direction === item.direction)) continue;
    const agreement = item.point.dot(point);
    if (agreement > score) {
      closest = item.direction;
      score = agreement;
    }
  }
  return closest;
}

function paintImage(context: CanvasRenderingContext2D, camera: PerspectiveCamera, image: HTMLImageElement) {
  const ratio = image.naturalWidth / image.naturalHeight;
  const halfWidth = 2.35 * Math.min(ratio, 1);
  const halfHeight = 2.35 / Math.max(ratio, 1);
  const tl = project(new Vector3(-halfWidth, halfHeight, 0), camera);
  const tr = project(new Vector3(halfWidth, halfHeight, 0), camera);
  const bl = project(new Vector3(-halfWidth, -halfHeight, 0), camera);
  const br = project(new Vector3(halfWidth, -halfHeight, 0), camera);

  context.save();
  context.transform(tr.x - tl.x, tr.y - tl.y, bl.x - tl.x, bl.y - tl.y, tl.x, tl.y);
  context.beginPath();
  context.moveTo(0, 0);
  context.lineTo(1, 0);
  context.lineTo(0, 1);
  context.clip();
  context.drawImage(image, 0, 0, 1, 1);
  context.restore();

  context.save();
  context.transform(br.x - bl.x, br.y - bl.y, br.x - tr.x, br.y - tr.y,
    bl.x + tr.x - br.x, bl.y + tr.y - br.y);
  context.beginPath();
  context.moveTo(1, 1);
  context.lineTo(1, 0);
  context.lineTo(0, 1);
  context.clip();
  context.drawImage(image, 0, 0, 1, 1);
  context.restore();

  context.beginPath();
  context.moveTo(tl.x, tl.y);
  context.lineTo(tr.x, tr.y);
  context.lineTo(br.x, br.y);
  context.lineTo(bl.x, bl.y);
  context.closePath();
  context.fillStyle = "rgba(12, 12, 12, .44)";
  context.fill();
}

function paintBeam(context: CanvasRenderingContext2D, camera: PerspectiveCamera, point: Vector3, color: string, strength: number, soft: boolean) {
  const bulb = project(point, camera);
  const center = SIZE / 2;
  const dx = center - bulb.x;
  const dy = center - bulb.y;
  const length = Math.hypot(dx, dy);
  if (length < 1) return;
  const spread = soft ? 27 : 16;
  const offsetX = -dy / length * spread;
  const offsetY = dx / length * spread;
  const beam = context.createLinearGradient(bulb.x, bulb.y, center, center);
  beam.addColorStop(0, color);
  beam.addColorStop(.15, color + "e0");
  beam.addColorStop(.72, color + "43");
  beam.addColorStop(1, color + "00");
  context.save();
  if (soft) context.filter = "blur(4px)";
  context.globalAlpha = strength;
  context.fillStyle = beam;
  context.beginPath();
  context.moveTo(bulb.x, bulb.y);
  context.lineTo(center + offsetX, center + offsetY);
  context.quadraticCurveTo(center + dx * .12, center + dy * .12, center - offsetX, center - offsetY);
  context.closePath();
  context.fill();
  context.restore();
}

export function CanvasRelightScene({ image, settings, disabled, onDirection, onRimDirection, onKeyPosition }: {
  readonly image: HTMLImageElement | undefined;
  readonly settings: RelightSettings;
  readonly disabled: boolean;
  readonly onDirection: (direction: LightDirection) => void;
  readonly onRimDirection: (direction: RimLightDirection) => void;
  readonly onKeyPosition?: (direction: LightDirection, angles: RelightAngles) => void;
}) {
  const [view, setView] = useState<View>("perspective");
  const [dragPoint, setDragPoint] = useState<{ light: Light; point: Vector3 } | null>(null);
  const drag = useRef<{ id: number; light: Light; rear: boolean; point: Vector3 | null } | null>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { camera, radius, grid } = useMemo(() => projection(view), [view]);
  const keyDirection = settings.direction ?? "front";
  const keyAngles = settings.angles ?? lightDirectionAngles(keyDirection);
  const key = dragPoint?.light === "key" ? dragPoint.point : spherePoint(keyAngles.azimuth, keyAngles.elevation);
  const rim = dragPoint?.light === "rim" ? dragPoint.point : settings.rimDirection ? directionPoint(settings.rimDirection) : null;
  const color = settings.color ?? "#ffffff";
  const brightness = (settings.brightness ?? 50) / 100;
  const soft = settings.diffusion === "soft";

  useLayoutEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const pixels = Math.round(SIZE * scale);
    if (target.width !== pixels || target.height !== pixels) target.width = target.height = pixels;
    const context = target.getContext("2d");
    if (!context) return;
    const center = SIZE / 2;
    context.setTransform(pixels / SIZE, 0, 0, pixels / SIZE, 0, 0);
    context.clearRect(0, 0, SIZE, SIZE);
    const shell = context.createRadialGradient(center, center, radius * .15, center, center, radius);
    shell.addColorStop(0, "#242424");
    shell.addColorStop(.72, "#303030");
    shell.addColorStop(1, "#484848");
    context.fillStyle = shell;
    context.beginPath();
    context.arc(center, center, radius, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = "rgba(255, 255, 255, .09)";
    context.lineWidth = 1;
    context.stroke();
    context.lineWidth = .65;
    context.strokeStyle = "rgba(210, 220, 224, .09)";
    for (const line of grid) {
      context.beginPath();
      for (const [index, point] of line.entries()) {
        if (index === 0) context.moveTo(point.x, point.y);
        else context.lineTo(point.x, point.y);
      }
      context.stroke();
    }
    context.fillStyle = "rgba(218, 228, 232, .24)";
    for (const item of DIRECTION_POINTS) {
      const dot = project(item.point, camera);
      context.beginPath();
      context.arc(dot.x, dot.y, 1.1, 0, Math.PI * 2);
      context.fill();
    }
    const beams = rim ? [{ point: rim, strength: .58 }, { point: key, strength: brightness }] : [{ point: key, strength: brightness }];
    for (const beam of beams.filter(item => item.point.z < 0)) paintBeam(context, camera, beam.point, color, beam.strength, soft);
    if (image) paintImage(context, camera, image);
    for (const beam of beams.filter(item => item.point.z >= 0)) paintBeam(context, camera, beam.point, color, beam.strength, soft);
  }, [brightness, camera, color, grid, image, key, radius, rim, soft]);

  function move(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    const bounds = canvas.current?.getBoundingClientRect();
    if (!active || active.id !== event.pointerId || !bounds || disabled) return;
    const x = (event.clientX - bounds.left) / bounds.width * SIZE - SIZE / 2;
    const y = (event.clientY - bounds.top) / bounds.height * SIZE - SIZE / 2;
    const limit = Math.min(1, (radius - .4) / (Math.hypot(x, y) || 1));
    const ray = new Raycaster();
    ray.setFromCamera(new Vector2(x * limit * 2 / SIZE, -y * limit * 2 / SIZE), camera);
    const point = ray.ray.intersectSphere(SPHERE, new Vector3());
    if (!point) return;
    if (active.rear) point.addScaledVector(ray.ray.direction, -2 * point.dot(ray.ray.direction));
    if (active.light === "rim" && point.z > 0) point.setZ(0).normalize().multiplyScalar(RADIUS);
    active.point = point;
    setDragPoint({ light: active.light, point });
  }

  function change(light: Light, direction: LightDirection) {
    if (light === "key") onDirection(direction);
    else if (RIM_LIGHT_DIRECTIONS.some(value => value === direction)) onRimDirection(direction as RimLightDirection);
  }

  function finish(event: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const active = drag.current;
    if (!active || active.id !== event.pointerId) return;
    drag.current = null;
    setDragPoint(null);
    if (!commit || disabled || !active.point) return;
    const direction = nearestDirection(active.point, active.light);
    if (active.light === "key" && onKeyPosition) {
      const { x, y, z } = active.point;
      const azimuth = (Math.round(Math.atan2(x, z) * 180 / Math.PI) + 360) % 360;
      const elevation = Math.round(Math.atan2(y, Math.hypot(x, z)) * 180 / Math.PI);
      onKeyPosition(direction, { azimuth, elevation });
    } else change(active.light, direction);
  }

  function nudge(x: number, y: number) {
    const azimuth = (keyAngles.azimuth + x * 5 + 360) % 360;
    const elevation = Math.max(-90, Math.min(90, keyAngles.elevation + y * 5));
    if (azimuth === keyAngles.azimuth && elevation === keyAngles.elevation) return;
    onKeyPosition?.(nearestDirection(spherePoint(azimuth, elevation), "key"), { azimuth, elevation });
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>, light: Light, point: Vector3) {
    const x = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    const y = event.key === "ArrowDown" ? -1 : event.key === "ArrowUp" ? 1 : 0;
    if ((!x && !y) || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (light === "key" && onKeyPosition) { nudge(x, y); return; }
    const offset = new Vector3(x, y, 0).applyQuaternion(camera.quaternion);
    change(light, nearestDirection(point.clone().addScaledVector(offset, RADIUS * .78), light));
  }

  function handle(light: Light, point: Vector3, direction: LightDirection) {
    const position = project(point, camera);
    const label = (light === "key" ? "主光源" : "轮廓光") + " · " + lightDirectionLabel(direction)
      + (light === "key" && settings.angles ? ` · 方位角 ${keyAngles.azimuth}°，仰角 ${keyAngles.elevation}°` : "");
    return <button type="button" className="canvas-relight-scene__bulb" data-light={light}
      style={{ left: position.x / 2 + "%", top: position.y / 2 + "%" }}
      aria-label={label} data-tooltip={label + "，拖动或按方向键调整"} disabled={disabled}
      onKeyDown={event => handleKey(event, light, point)}
      onClick={event => { if (event.detail === 0 && !(light === "key" && onKeyPosition)) change(light, direction); }}
      onPointerDown={event => {
        if (disabled || drag.current || event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { id: event.pointerId, light, rear: camera.position.dot(point) < RADIUS ** 2, point: null };
      }}
      onPointerMove={move} onPointerUp={event => finish(event, true)}
      onPointerCancel={event => finish(event, false)} onLostPointerCapture={event => finish(event, false)} />;
  }

  return <div className="canvas-relight-scene" data-active={!!settings.direction || !!settings.rimDirection}>
    <div className="canvas-relight-scene__views" role="group" aria-label="打光预览视角">
      <button type="button" aria-pressed={view === "perspective"} onClick={() => setView("perspective")}>透视</button>
      <button type="button" aria-pressed={view === "front"} onClick={() => setView("front")}>正面</button>
    </div>
    <div className="canvas-relight-scene__globe">
      <canvas ref={canvas} aria-hidden="true" />
      {handle("key", key, keyDirection)}
      {rim && settings.rimDirection ? handle("rim", rim, settings.rimDirection) : null}
      {onKeyPosition && ([
        ["up", "向上", "⌃", 0, 1], ["left", "向左", "‹", -1, 0],
        ["right", "向右", "›", 1, 0], ["down", "向下", "⌄", 0, -1],
      ] as const).map(([side, label, glyph, x, y]) => <button key={side} type="button"
        className="canvas-relight-scene__nudge" data-side={side} aria-label={`${label}移动灯光 5°`}
        disabled={disabled} onClick={() => nudge(x, y)}>{glyph}</button>)}
    </div>
  </div>;
}
