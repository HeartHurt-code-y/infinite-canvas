import * as T from "three";

/**
 * 3D 高斯泼溅（.splat / .ply）解析器、分级着色器渲染器与地面自动检测/吸附引擎
 */

export type SplatQuality = "smooth" | "standard" | "high";

export const SPLAT_QUALITY_LIMITS: Record<SplatQuality, { readonly label: string; readonly maxSplats: number; readonly sizeScale: number }> = {
  smooth: { label: "流畅（40K）", maxSplats: 40_000, sizeScale: 1.35 },
  standard: { label: "标准（120K）", maxSplats: 120_000, sizeScale: 1.05 },
  high: { label: "高质量（300K）", maxSplats: 300_000, sizeScale: 0.88 },
};

export interface ParsedGaussianCloud {
  readonly count: number;
  readonly positions: Float32Array;
  readonly colors: Float32Array; // RGBA normalized [0..1]
  readonly sizes: Float32Array;
  readonly groundY: number;
  readonly boundsMin: [number, number, number];
  readonly boundsMax: [number, number, number];
}

const SH_C0 = 0.28209479177387814;

/** 解析标准 32 字节/点 .splat 二进制或 ASCII/Binary .ply 高斯泼溅/点云文件 */
export function parseGaussianSplatBuffer(
  buffer: ArrayBuffer,
  filename: string,
  quality: SplatQuality,
): ParsedGaussianCloud {
  const lower = filename.toLowerCase();
  const limit = SPLAT_QUALITY_LIMITS[quality].maxSplats;
  if (lower.endsWith(".ply")) {
    return parsePlySplat(buffer, limit);
  }
  return parseRawSplat(buffer, limit);
}

function parseRawSplat(buffer: ArrayBuffer, maxSplats: number): ParsedGaussianCloud {
  const rowBytes = 32;
  const total = Math.floor(buffer.byteLength / rowBytes);
  if (total <= 0) throw new Error("无法识别的 .splat 文件：数据为空");
  const stride = Math.max(1, Math.ceil(total / maxSplats));
  const outCount = Math.ceil(total / stride);

  const positions = new Float32Array(outCount * 3);
  const colors = new Float32Array(outCount * 4);
  const sizes = new Float32Array(outCount);
  const f32 = new Float32Array(buffer);
  const u8 = new Uint8Array(buffer);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

  let dst = 0;
  for (let i = 0; i < total && dst < outCount; i += stride) {
    const fOff = i * 8;
    const bOff = i * 32;
    const x = f32[fOff]!;
    const y = -f32[fOff + 1]!; // 标准 .splat 常见 Y-down，翻转至 Three.js Y-up
    const z = f32[fOff + 2]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const sx = f32[fOff + 3]!;
    const sy = f32[fOff + 4]!;
    const sz = f32[fOff + 5]!;
    const avgScale = Math.max(0.015, Math.min(1.5, (Math.abs(sx) + Math.abs(sy) + Math.abs(sz)) / 3));

    positions[dst * 3] = x;
    positions[dst * 3 + 1] = y;
    positions[dst * 3 + 2] = z;
    colors[dst * 4] = u8[bOff + 24]! / 255;
    colors[dst * 4 + 1] = u8[bOff + 25]! / 255;
    colors[dst * 4 + 2] = u8[bOff + 26]! / 255;
    colors[dst * 4 + 3] = Math.max(0.05, u8[bOff + 27]! / 255);
    sizes[dst] = avgScale;

    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
    dst++;
  }

  const groundY = detectGroundPlaneY(positions, dst, minY, maxY);
  return {
    count: dst,
    positions: positions.subarray(0, dst * 3),
    colors: colors.subarray(0, dst * 4),
    sizes: sizes.subarray(0, dst),
    groundY,
    boundsMin: [minX, minY, minZ],
    boundsMax: [maxX, maxY, maxZ],
  };
}

function parsePlySplat(buffer: ArrayBuffer, maxSplats: number): ParsedGaussianCloud {
  const bytes = new Uint8Array(buffer);
  const headerSlice = new TextDecoder("ascii").decode(bytes.subarray(0, Math.min(bytes.length, 8192)));
  const endMarker = "end_header";
  const markerIdx = headerSlice.indexOf(endMarker);
  if (markerIdx < 0) throw new Error("无效的 PLY 文件：缺少 end_header");
  let headerEnd = markerIdx + endMarker.length;
  if (bytes[headerEnd] === 13) headerEnd++;
  if (bytes[headerEnd] === 10) headerEnd++;

  const headerLines = headerSlice.slice(0, markerIdx).split(/\r?\n/);
  let isAscii = false;
  let vertexCount = 0;
  const props: { name: string; type: string; size: number }[] = [];
  let inVertex = false;

  const typeBytes = (t: string) =>
    t === "double" || t === "float64" ? 8
      : t === "float" || t === "float32" || t === "int" || t === "uint" || t === "int32" || t === "uint32" ? 4
      : t === "short" || t === "ushort" || t === "int16" || t === "uint16" ? 2
      : 1;

  for (const rawLine of headerLines) {
    const parts = rawLine.trim().split(/\s+/);
    if (parts[0] === "format") isAscii = parts[1] === "ascii";
    else if (parts[0] === "element") {
      inVertex = parts[1] === "vertex";
      if (inVertex) vertexCount = Number(parts[2] ?? 0);
    } else if (parts[0] === "property" && inVertex && parts.length >= 3 && parts[1] !== "list") {
      props.push({ type: parts[1]!, name: parts[2]!, size: typeBytes(parts[1]!) });
    }
  }
  if (vertexCount <= 0) throw new Error("PLY 文件中未找到 vertex 顶点数据");

  const stride = Math.max(1, Math.ceil(vertexCount / maxSplats));
  const outCount = Math.ceil(vertexCount / stride);
  const positions = new Float32Array(outCount * 3);
  const colors = new Float32Array(outCount * 4);
  const sizes = new Float32Array(outCount);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let dst = 0;

  if (isAscii) {
    const body = new TextDecoder("utf-8").decode(bytes.subarray(headerEnd));
    const lines = body.split(/\r?\n/);
    const idx = (n: string) => props.findIndex((p) => p.name === n);
    const ix = idx("x"), iy = idx("y"), iz = idx("z");
    const ir = idx("red"), ig = idx("green"), ib = idx("blue");
    const idc0 = idx("f_dc_0"), idc1 = idx("f_dc_1"), idc2 = idx("f_dc_2");
    for (let i = 0; i < Math.min(vertexCount, lines.length) && dst < outCount; i += stride) {
      const cols = lines[i]!.trim().split(/\s+/);
      if (cols.length < 3) continue;
      const x = Number(cols[ix] ?? 0);
      const y = Number(cols[iy] ?? 0);
      const z = Number(cols[iz] ?? 0);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      positions[dst * 3] = x;
      positions[dst * 3 + 1] = y;
      positions[dst * 3 + 2] = z;
      if (ir >= 0 && ig >= 0 && ib >= 0) {
        colors[dst * 4] = Number(cols[ir] ?? 200) / 255;
        colors[dst * 4 + 1] = Number(cols[ig] ?? 200) / 255;
        colors[dst * 4 + 2] = Number(cols[ib] ?? 200) / 255;
      } else if (idc0 >= 0 && idc1 >= 0 && idc2 >= 0) {
        colors[dst * 4] = Math.max(0, Math.min(1, 0.5 + SH_C0 * Number(cols[idc0] ?? 0)));
        colors[dst * 4 + 1] = Math.max(0, Math.min(1, 0.5 + SH_C0 * Number(cols[idc1] ?? 0)));
        colors[dst * 4 + 2] = Math.max(0, Math.min(1, 0.5 + SH_C0 * Number(cols[idc2] ?? 0)));
      } else {
        colors[dst * 4] = 0.78; colors[dst * 4 + 1] = 0.82; colors[dst * 4 + 2] = 0.88;
      }
      colors[dst * 4 + 3] = 0.92;
      sizes[dst] = 0.08;
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
      dst++;
    }
  } else {
    const offsets = new Map<string, { offset: number; type: string }>();
    let rowSize = 0;
    for (const p of props) {
      offsets.set(p.name, { offset: rowSize, type: p.type });
      rowSize += p.size;
    }
    const view = new DataView(buffer, headerEnd);
    const readVal = (base: number, key: string, fallback = 0) => {
      const spec = offsets.get(key);
      if (!spec || base + spec.offset + 4 > view.byteLength + 3) return fallback;
      switch (spec.type) {
        case "float": case "float32": return view.getFloat32(base + spec.offset, true);
        case "double": case "float64": return view.getFloat64(base + spec.offset, true);
        case "uchar": case "uint8": return view.getUint8(base + spec.offset);
        default: return view.getFloat32(base + spec.offset, true);
      }
    };
    const hasSh = offsets.has("f_dc_0");
    const hasRgb = offsets.has("red");
    const hasOpacity = offsets.has("opacity");
    const hasScale = offsets.has("scale_0");

    for (let i = 0; i < vertexCount && dst < outCount; i += stride) {
      const base = i * rowSize;
      if (base + rowSize > view.byteLength) break;
      const x = readVal(base, "x");
      const y = -readVal(base, "y");
      const z = readVal(base, "z");
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      positions[dst * 3] = x;
      positions[dst * 3 + 1] = y;
      positions[dst * 3 + 2] = z;
      if (hasSh) {
        colors[dst * 4] = Math.max(0, Math.min(1, 0.5 + SH_C0 * readVal(base, "f_dc_0")));
        colors[dst * 4 + 1] = Math.max(0, Math.min(1, 0.5 + SH_C0 * readVal(base, "f_dc_1")));
        colors[dst * 4 + 2] = Math.max(0, Math.min(1, 0.5 + SH_C0 * readVal(base, "f_dc_2")));
      } else if (hasRgb) {
        colors[dst * 4] = readVal(base, "red", 200) / 255;
        colors[dst * 4 + 1] = readVal(base, "green", 200) / 255;
        colors[dst * 4 + 2] = readVal(base, "blue", 200) / 255;
      } else {
        colors[dst * 4] = 0.8; colors[dst * 4 + 1] = 0.85; colors[dst * 4 + 2] = 0.9;
      }
      const alpha = hasOpacity ? 1 / (1 + Math.exp(-readVal(base, "opacity"))) : 0.9;
      colors[dst * 4 + 3] = Math.max(0.06, Math.min(1, alpha));
      sizes[dst] = hasScale
        ? Math.max(0.02, Math.min(1.2, Math.exp((readVal(base, "scale_0") + readVal(base, "scale_1") + readVal(base, "scale_2")) / 3)))
        : 0.08;
      if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
      dst++;
    }
  }

  const groundY = detectGroundPlaneY(positions, dst, minY, maxY);
  return {
    count: dst,
    positions: positions.subarray(0, dst * 3),
    colors: colors.subarray(0, dst * 4),
    sizes: sizes.subarray(0, dst),
    groundY,
    boundsMin: [minX, minY, minZ],
    boundsMax: [maxX, maxY, maxZ],
  };
}

/**
 * 自动地面平面检测（低位分桶直方图峰值拟合）：
 * 聚焦点云底部 35% 高度区间，找到密度最高的水平支撑面作为场景地面 Y。
 */
function detectGroundPlaneY(positions: Float32Array, count: number, minY: number, maxY: number): number {
  if (count === 0 || !Number.isFinite(minY) || !Number.isFinite(maxY)) return 0;
  const span = Math.max(0.01, maxY - minY);
  const cutoffY = minY + span * 0.35;
  const bins = 48;
  const hist = new Uint32Array(bins);
  for (let i = 0; i < count; i++) {
    const y = positions[i * 3 + 1]!;
    if (y > cutoffY) continue;
    const b = Math.min(bins - 1, Math.max(0, Math.floor(((y - minY) / Math.max(0.001, cutoffY - minY)) * bins)));
    hist[b] = (hist[b] ?? 0) + 1;
  }
  let bestBin = 0;
  let bestCount = 0;
  for (let i = 0; i < bins; i++) {
    if ((hist[i] ?? 0) > bestCount) {
      bestCount = hist[i]!;
      bestBin = i;
    }
  }
  return Number((minY + ((bestBin + 0.5) / bins) * (cutoffY - minY)).toFixed(3));
}

/** 创建软高斯径向衰减着色器 Points 网格 + 可选地面碰撞平面调试网格 */
export function buildGaussianSplatMesh(
  cloud: ParsedGaussianCloud,
  quality: SplatQuality,
  showCollisionPlane: boolean,
): T.Group {
  const group = new T.Group();
  const geo = new T.BufferGeometry();
  geo.setAttribute("position", new T.BufferAttribute(cloud.positions, 3));
  geo.setAttribute("aColor", new T.BufferAttribute(cloud.colors, 4));
  geo.setAttribute("aSize", new T.BufferAttribute(cloud.sizes, 1));

  const mat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uSizeScale: { value: SPLAT_QUALITY_LIMITS[quality].sizeScale * 180.0 },
    },
    vertexShader: `
      attribute vec4 aColor;
      attribute float aSize;
      uniform float uSizeScale;
      varying vec4 vColor;
      void main() {
        vColor = aColor;
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = clamp(aSize * uSizeScale / max(0.35, -mvPosition.z), 1.5, 42.0);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      varying vec4 vColor;
      void main() {
        vec2 c = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(c, c);
        if (r2 > 1.0) discard;
        float g = exp(-r2 * 2.6);
        gl_FragColor = vec4(vColor.rgb, vColor.a * g);
      }
    `,
  });

  const points = new T.Points(geo, mat);
  // 将检测到的地面自动对齐到世界坐标 y=0
  points.position.y = -cloud.groundY;
  group.add(points);

  if (showCollisionPlane) {
    const w = Math.max(4, (cloud.boundsMax[0] - cloud.boundsMin[0]) * 1.1);
    const d = Math.max(4, (cloud.boundsMax[2] - cloud.boundsMin[2]) * 1.1);
    const plane = new T.Mesh(
      new T.PlaneGeometry(w, d),
      new T.MeshBasicMaterial({ color: 0x3fdafd, transparent: true, opacity: 0.16, side: T.DoubleSide }),
    );
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = 0.01;
    group.add(plane);
  }
  return group;
}
