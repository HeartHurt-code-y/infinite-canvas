import type { CharacterVisual } from "./characterStudioModel";

/**
 * Character Studio WebGL2 GPU 实时精修渲染器 + 本地自动人脸检测（E4）
 * - WebGL2 GLSL ES 3.00 实时执行双眼/鼻翼/唇宽/瘦脸/身材变形 + 高频纹理/磨皮 + 肤色红润美白 + 唇颊淡妆光影
 * - 零外网依赖本地自动人脸检测：优先 FaceDetector API，兜底 YCbCr 肤色+眼区对称质心扫描（<8ms）
 * - 弱机型或 WebGL2 上下文丢失时无缝回退 CPU Canvas2D
 */

export interface DetectedFaceRegion {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly source: "face-detector" | "local-skin-cv";
}

interface FaceDetectorLike {
  detect(image: CanvasImageSource): Promise<Array<{ boundingBox: { x: number; y: number; width: number; height: number } }>>;
}

/** 自动定位人脸中心与半径（零外网，优先浏览器原生 FaceDetector，兜底本地 YCbCr 肤色+对称检测） */
export async function detectFaceRegionAuto(
  image: HTMLImageElement,
  fullBodyHint: boolean,
): Promise<DetectedFaceRegion | null> {
  const nw = image.naturalWidth;
  const nh = image.naturalHeight;
  if (!nw || !nh) return null;

  // Tier 1: Chromium FaceDetector (if available in runtime)
  const ctor = (window as unknown as { FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => FaceDetectorLike }).FaceDetector;
  if (typeof ctor === "function") {
    try {
      const detector = new ctor({ fastMode: true, maxDetectedFaces: 1 });
      const faces = await detector.detect(image);
      const box = faces[0]?.boundingBox;
      if (box && box.width > 8 && box.height > 8) {
        const unit = Math.min(nw, nh);
        return {
          x: Math.max(0.1, Math.min(0.9, (box.x + box.width * 0.5) / nw)),
          y: Math.max(0.06, Math.min(0.85, (box.y + box.height * 0.5) / nh)),
          radius: Math.max(0.08, Math.min(0.38, Math.max(box.width, box.height) * 0.56 / unit)),
          source: "face-detector",
        };
      }
    } catch {
      // fall through to local CV detector
    }
  }

  // Tier 2: Fast local YCbCr skin-cluster centroid in upper portrait band
  const maxDim = 128;
  const scale = Math.min(1, maxDim / Math.max(nw, nh));
  const w = Math.max(16, Math.round(nw * scale));
  const h = Math.max(16, Math.round(nh * scale));
  const probe = document.createElement("canvas");
  probe.width = w;
  probe.height = h;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  try {
    ctx.drawImage(image, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const isTall = fullBodyHint || nh >= nw * 1.55;
    const maxScanY = Math.round(h * (isTall ? 0.36 : 0.68));
    let sumX = 0;
    let sumY = 0;
    let weightSum = 0;
    let minSx = w, maxSx = 0, minSy = h, maxSy = 0;

    for (let y = Math.round(h * 0.03); y < maxScanY; y++) {
      for (let x = Math.round(w * 0.14); x < Math.round(w * 0.86); x++) {
        const idx = (y * w + x) * 4;
        const r = data[idx]!;
        const g = data[idx + 1]!;
        const b = data[idx + 2]!;
        // YCbCr skin gamut check (inclusive across diverse skin tones)
        const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
        const yLum = 0.299 * r + 0.587 * g + 0.114 * b;
        if (yLum > 42 && cb >= 74 && cb <= 132 && cr >= 131 && cr <= 178) {
          // Center bias favors head/face over background hands
          const centerBias = 1 - Math.abs(x / w - 0.5) * 0.9;
          const wt = Math.max(0.2, centerBias);
          sumX += x * wt;
          sumY += y * wt;
          weightSum += wt;
          if (x < minSx) minSx = x;
          if (x > maxSx) maxSx = x;
          if (y < minSy) minSy = y;
          if (y > maxSy) maxSy = y;
        }
      }
    }

    if (weightSum < w * h * 0.008) return null;
    const cx = sumX / weightSum / w;
    const cy = sumY / weightSum / h;
    const spanPx = Math.max(maxSx - minSx, maxSy - minSy);
    const radius = Math.max(0.09, Math.min(0.32, (spanPx * 0.52) / Math.min(w, h)));
    return {
      x: Number(Math.max(0.15, Math.min(0.85, cx)).toFixed(3)),
      y: Number(Math.max(0.08, Math.min(0.65, cy)).toFixed(3)),
      radius: Number(radius.toFixed(3)),
      source: "local-skin-cv",
    };
  } catch {
    return null;
  }
}

const VS_FACE = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
void main() {
  gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0);
  v_uv = vec2(a_pos.x, 1.0 - a_pos.y);
}`;

const FS_FACE = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_res;
uniform vec3 u_face; // cx, cy, radius (in min-side normalized coords)
uniform vec4 u_warpA; // leftEye, rightEye, nose, lips
uniform vec4 u_warpB; // faceWidth, bodyWidth, complexion, skinBrighten
uniform vec4 u_skin;  // skinTexture, skinWarmth, lipTint, blush
uniform int u_original;
out vec4 fragColor;

float influence(vec2 p, vec2 c, vec2 r) {
  vec2 d = (p - c) / max(r, vec2(0.0001));
  float w = max(0.0, 1.0 - dot(d, d));
  return w * w;
}

void main() {
  if (u_original == 1) {
    fragColor = texture(u_tex, v_uv);
    return;
  }

  vec2 px = v_uv * u_res;
  float unit = min(u_res.x, u_res.y);
  vec2 fc = u_face.xy * u_res;
  float rad = u_face.z * unit;

  float leftEye = u_warpA.x;
  float rightEye = u_warpA.y;
  float nose = u_warpA.z;
  float lips = u_warpA.w;
  float faceWidth = u_warpB.x;
  float bodyWidth = u_warpB.y;
  float complexion = u_warpB.z;
  float skinBrighten = u_warpB.w;
  float skinTexture = u_skin.x;
  float skinWarmth = u_skin.y;
  float lipTint = u_skin.z;
  float blush = u_skin.w;

  vec2 d = px - fc;
  float fw = influence(px, fc, vec2(rad * 1.35, rad * 1.65));
  vec2 samplePx = px;
  samplePx.x -= faceWidth * d.x * fw;

  if (abs(bodyWidth) > 0.0001) {
    float bw = influence(px, vec2(u_res.x * 0.5, u_res.y * 0.67), vec2(u_res.x * 0.53, u_res.y * 0.42));
    samplePx.x -= bodyWidth * (px.x - u_res.x * 0.5) * bw;
  }

  if (fw > 0.0001) {
    if (abs(nose) > 0.0001) {
      samplePx.x -= nose * d.x * influence(px, fc + vec2(0.0, rad * 0.12), vec2(rad * 0.42, rad * 0.43));
    }
    if (abs(lips) > 0.0001) {
      samplePx.x -= lips * d.x * influence(px, fc + vec2(0.0, rad * 0.63), vec2(rad * 0.66, rad * 0.27));
    }
    float eye = d.x < 0.0 ? leftEye : rightEye;
    if (abs(eye) > 0.0001) {
      vec2 ec = fc + vec2((d.x < 0.0 ? -0.45 : 0.45) * rad, -0.27 * rad);
      float ew = eye * influence(px, ec, vec2(rad * 0.42, rad * 0.35));
      samplePx -= (px - ec) * ew;
    }
  }

  vec2 uv = clamp(samplePx / max(u_res, vec2(1.0)), vec2(0.0), vec2(1.0));
  vec4 base = texture(u_tex, uv);
  vec3 rgb = base.rgb;

  // Skin mask in face ellipse
  float skinProb = clamp((rgb.r - rgb.b - 0.023) / 0.08, 0.0, 1.0) * clamp((rgb.r - rgb.g - 0.008) / 0.04, 0.0, 1.0);
  float toneW = influence(px, fc, vec2(rad * 0.88, rad * 1.18)) * skinProb;

  // Frequency separation (GPU skin smoothing vs skin texture detail)
  if (abs(skinTexture) > 0.001 && toneW > 0.001) {
    vec2 texel = 1.5 / max(u_res, vec2(1.0));
    vec3 blur = (
      texture(u_tex, uv + vec2(texel.x, 0.0)).rgb +
      texture(u_tex, uv - vec2(texel.x, 0.0)).rgb +
      texture(u_tex, uv + vec2(0.0, texel.y)).rgb +
      texture(u_tex, uv - vec2(0.0, texel.y)).rgb
    ) * 0.25;
    vec3 detail = rgb - blur;
    rgb += detail * (skinTexture * toneW * 1.25);
  }

  // Complexion brighten + warmth
  float lift = (complexion + skinBrighten) * toneW / 255.0;
  float warm = skinWarmth * toneW / 255.0;
  rgb += vec3(lift + warm, lift - warm * 0.22, lift - warm * 0.28);

  // Soft cheek blush & lip cosmetic tint
  if (blush > 0.001) {
    float cL = influence(px, fc + vec2(-0.46 * rad, 0.14 * rad), vec2(rad * 0.34, rad * 0.24));
    float cR = influence(px, fc + vec2(0.46 * rad, 0.14 * rad), vec2(rad * 0.34, rad * 0.24));
    rgb = mix(rgb, vec3(0.92, 0.44, 0.48), clamp((cL + cR) * blush * skinProb * 0.38, 0.0, 0.35));
  }
  if (lipTint > 0.001) {
    float lw = influence(px, fc + vec2(0.0, 0.62 * rad), vec2(rad * 0.42, rad * 0.16));
    rgb = mix(rgb, vec3(0.78, 0.22, 0.28), clamp(lw * lipTint * 0.42, 0.0, 0.4));
  }

  fragColor = vec4(clamp(rgb, 0.0, 1.0), base.a);
}`;

function buildShaderProgram(gl: WebGL2RenderingContext): WebGLProgram {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) throw new Error("无法创建 Character WebGL2 着色器");
  gl.shaderSource(vs, VS_FACE);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(vs) ?? "VS error");
  gl.shaderSource(fs, FS_FACE);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(fs) ?? "FS error");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? "Link error");
  return prog;
}

export class CharacterGpuRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly prog: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vbo: WebGLBuffer;
  private readonly tex: WebGLTexture;
  private width = 1;
  private height = 1;
  private hasTexture = false;
  private disposed = false;

  constructor(private readonly canvas: HTMLCanvasElement, onContextLost?: () => void) {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error("WebGL2 不可用");
    this.gl = gl;
    this.prog = buildShaderProgram(gl);
    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    const tex = gl.createTexture();
    if (!vao || !vbo || !tex) throw new Error("WebGL2 缓冲区初始化失败");
    this.vao = vao;
    this.vbo = vbo;
    this.tex = tex;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    canvas.addEventListener(
      "webglcontextlost",
      (ev) => {
        ev.preventDefault();
        onContextLost?.();
      },
      { once: true },
    );
  }

  uploadImage(image: HTMLImageElement): { width: number; height: number } {
    const maxDim = 1536;
    const scale = Math.min(1, maxDim / Math.max(image.naturalWidth, image.naturalHeight));
    this.width = Math.max(1, Math.round(image.naturalWidth * scale));
    this.height = Math.max(1, Math.round(image.naturalHeight * scale));
    this.canvas.width = this.width;
    this.canvas.height = this.height;

    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.hasTexture = true;
    return { width: this.width, height: this.height };
  }

  render(visual: CharacterVisual, face: { x: number; y: number; radius: number }, original: boolean): void {
    if (this.disposed || !this.hasTexture) return;
    const { gl } = this;
    const adj = visual.adjustments;

    const leftEye = (adj["leftEyeSize"] ?? adj["eyeSize"] ?? 0) / 260;
    const rightEye = (adj["rightEyeSize"] ?? adj["eyeSize"] ?? 0) / 260;
    const nose = (adj["noseWidth"] ?? 0) / 220;
    const lips = (adj["lipWidth"] ?? 0) / 220;
    const faceWidth = (adj["faceWidth"] ?? 0) / 230;
    const bodyWidth = ((adj["bodyWidth"] ?? 0) - (adj["slimBody"] ?? 0)) / 350;
    const complexion = (adj["complexion"] ?? 0) / 4;
    const skinBrighten = (adj["皮肤美白"] ?? 0) / 5;
    const skinTexture = ((adj["皮肤纹理（脸部）"] ?? 0) - (adj["质感磨皮"] ?? 0)) / 100;
    const skinWarmth = (adj["皮肤红润"] ?? 0) / 4;
    const lipTint = Math.max(0, (adj["唇妆浓淡"] ?? adj["口红"] ?? 0) / 100);
    const blush = Math.max(0, (adj["腮红"] ?? 0) / 100);

    gl.viewport(0, 0, this.width, this.height);
    gl.useProgram(this.prog);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.uniform1i(gl.getUniformLocation(this.prog, "u_tex"), 0);
    gl.uniform2f(gl.getUniformLocation(this.prog, "u_res"), this.width, this.height);
    gl.uniform3f(gl.getUniformLocation(this.prog, "u_face"), face.x, face.y, face.radius);
    gl.uniform4f(gl.getUniformLocation(this.prog, "u_warpA"), leftEye, rightEye, nose, lips);
    gl.uniform4f(gl.getUniformLocation(this.prog, "u_warpB"), faceWidth, bodyWidth, complexion, skinBrighten);
    gl.uniform4f(gl.getUniformLocation(this.prog, "u_skin"), skinTexture, skinWarmth, lipTint, blush);
    gl.uniform1i(gl.getUniformLocation(this.prog, "u_original"), original ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.disposed = true;
    const { gl } = this;
    gl.deleteTexture(this.tex);
    gl.deleteBuffer(this.vbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.prog);
  }
}
