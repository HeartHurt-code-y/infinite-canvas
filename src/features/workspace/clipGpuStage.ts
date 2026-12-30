/**
 * 独立 GPU 多轨视频剪辑实时合成舞台（WebGL2）
 * - 实时硬件合成 A/B 主视频层、6 种 GLSL 转场着色器（fade/black/white/fadein/fadeout/dip）
 * - 支持 B-Roll 全屏覆盖、画中画（PiP 四角缩放）以及离屏 HTML 花字纹理合成
 * - 自动处理视频帧未就绪态与上下文丢失回落
 */

export type ClipTransitionKind = "fade" | "black" | "white" | "fadein" | "fadeout" | "dip";

export interface GpuPipLayer {
  readonly video: HTMLVideoElement;
  readonly mode: "b_roll" | "picture_in_picture";
  readonly corner: "top_left" | "top_right" | "bottom_left" | "bottom_right";
  readonly scale: number;
}

export interface GpuStageFrameInput {
  readonly primaryVideo: HTMLVideoElement | null;
  readonly secondaryVideo: HTMLVideoElement | null;
  readonly transitionKind: ClipTransitionKind | null;
  readonly transitionPhase: number;
  readonly primaryAlpha: number;
  readonly secondaryAlpha: number;
  readonly pipLayers: readonly GpuPipLayer[];
  readonly textStageCanvas: HTMLCanvasElement | null;
}

const TRANSITION_CODE: Record<ClipTransitionKind, number> = {
  fade: 1,
  black: 2,
  white: 3,
  fadein: 4,
  fadeout: 5,
  dip: 6,
};

const VS_QUAD = `#version 300 es
in vec2 a_pos;
out vec2 v_uv;
uniform vec4 u_rect; // x, y, w, h in [0..1] top-left origin
void main() {
  vec2 p = u_rect.xy + a_pos * u_rect.zw;
  vec2 ndc = vec2(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = a_pos;
}`;

const FS_MAIN_BLEND = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_texA;
uniform sampler2D u_texB;
uniform int u_hasA;
uniform int u_hasB;
uniform int u_transition;
uniform float u_phase;
uniform float u_alphaA;
uniform float u_alphaB;
out vec4 fragColor;

void main() {
  vec4 colA = u_hasA == 1 ? texture(u_texA, v_uv) : vec4(0.0, 0.0, 0.0, 1.0);
  vec4 colB = u_hasB == 1 ? texture(u_texB, v_uv) : vec4(0.0, 0.0, 0.0, 1.0);
  colA.rgb *= u_alphaA;
  colB.rgb *= u_alphaB;
  float p = clamp(u_phase, 0.0, 1.0);

  if (u_transition == 1) {
    // 叠化 (Cross Dissolve)
    fragColor = vec4(mix(colA.rgb, colB.rgb, smoothstep(0.0, 1.0, p)), 1.0);
    return;
  }
  if (u_transition == 2) {
    // 闪黑 (Fade to Black)
    vec3 rgb = p < 0.5 ? colA.rgb * (1.0 - p * 2.0) : colB.rgb * ((p - 0.5) * 2.0);
    fragColor = vec4(rgb, 1.0);
    return;
  }
  if (u_transition == 3) {
    // 闪白 (Fade to White)
    vec3 rgb = p < 0.5 ? mix(colA.rgb, vec3(1.0), p * 2.0) : mix(vec3(1.0), colB.rgb, (p - 0.5) * 2.0);
    fragColor = vec4(rgb, 1.0);
    return;
  }
  if (u_transition == 4) {
    // 淡入 (Incoming Fade-In over darkened base)
    float s = smoothstep(0.0, 1.0, p);
    vec3 rgb = mix(colA.rgb * (1.0 - s * 0.85), colB.rgb, s);
    fragColor = vec4(rgb, 1.0);
    return;
  }
  if (u_transition == 5) {
    // 淡出 (Outgoing Fade-Out then reveal incoming)
    float s = smoothstep(0.0, 1.0, p);
    vec3 rgb = mix(colA.rgb * (1.0 - s), colB.rgb * smoothstep(0.25, 1.0, p), s);
    fragColor = vec4(rgb, 1.0);
    return;
  }
  if (u_transition == 6) {
    // 渐隐渐显 (Smooth Dip through dark charcoal)
    float dipOut = 1.0 - smoothstep(0.0, 0.48, p);
    float dipIn = smoothstep(0.52, 1.0, p);
    vec3 rgb = colA.rgb * dipOut + colB.rgb * dipIn;
    fragColor = vec4(rgb, 1.0);
    return;
  }
  fragColor = vec4(u_hasA == 1 ? colA.rgb : vec3(0.0), 1.0);
}`;

const FS_OVERLAY = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_opacity;
out vec4 fragColor;
void main() {
  vec4 c = texture(u_tex, v_uv);
  fragColor = vec4(c.rgb, c.a * u_opacity);
}`;

function buildProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const vs = gl.createShader(gl.VERTEX_SHADER);
  const fs = gl.createShader(gl.FRAGMENT_SHADER);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) throw new Error("无法创建 WebGL2 合成着色器");
  gl.shaderSource(vs, vsSrc);
  gl.compileShader(vs);
  if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(vs) ?? "VS compile error");
  }
  gl.shaderSource(fs, fsSrc);
  gl.compileShader(fs);
  if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(fs) ?? "FS compile error");
  }
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(prog) ?? "Program link error");
  }
  return prog;
}

function createVideoTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture();
  if (!tex) throw new Error("无法创建 WebGL2 纹理");
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
  return tex;
}

export class ClipGpuStage {
  private readonly gl: WebGL2RenderingContext;
  private readonly mainProg: WebGLProgram;
  private readonly overlayProg: WebGLProgram;
  private readonly vao: WebGLVertexArrayObject;
  private readonly vbo: WebGLBuffer;
  private readonly texA: WebGLTexture;
  private readonly texB: WebGLTexture;
  private readonly texPip: WebGLTexture;
  private readonly texText: WebGLTexture;
  private disposed = false;

  constructor(private readonly canvas: HTMLCanvasElement, onContextLost?: () => void) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error("WebGL2 不可用，已切回 DOM 合成预览");
    this.gl = gl;
    this.mainProg = buildProgram(gl, VS_QUAD, FS_MAIN_BLEND);
    this.overlayProg = buildProgram(gl, VS_QUAD, FS_OVERLAY);

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) throw new Error("WebGL2 缓冲区初始化失败");
    this.vao = vao;
    this.vbo = vbo;

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    this.texA = createVideoTexture(gl);
    this.texB = createVideoTexture(gl);
    this.texPip = createVideoTexture(gl);
    this.texText = createVideoTexture(gl);

    canvas.addEventListener(
      "webglcontextlost",
      (ev) => {
        ev.preventDefault();
        onContextLost?.();
      },
      { once: true },
    );
  }

  resize(widthCss: number, heightCss: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(widthCss * dpr));
    const h = Math.max(2, Math.round(heightCss * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
  }

  private uploadSource(tex: WebGLTexture, source: HTMLVideoElement | HTMLCanvasElement | null): boolean {
    if (!source) return false;
    if (source instanceof HTMLVideoElement) {
      if (source.readyState < 2 || source.videoWidth === 0 || source.videoHeight === 0) return false;
    } else if (source.width === 0 || source.height === 0) {
      return false;
    }
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return true;
  }

  render(input: GpuStageFrameInput): void {
    if (this.disposed) return;
    const { gl } = this;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindVertexArray(this.vao);

    const hasA = this.uploadSource(this.texA, input.primaryVideo);
    const hasB = this.uploadSource(this.texB, input.secondaryVideo);

    gl.disable(gl.BLEND);
    gl.useProgram(this.mainProg);
    gl.uniform4f(gl.getUniformLocation(this.mainProg, "u_rect"), 0, 0, 1, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texA);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "u_texA"), 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.texB);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "u_texB"), 1);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "u_hasA"), hasA ? 1 : 0);
    gl.uniform1i(gl.getUniformLocation(this.mainProg, "u_hasB"), hasB ? 1 : 0);
    gl.uniform1i(
      gl.getUniformLocation(this.mainProg, "u_transition"),
      input.transitionKind ? TRANSITION_CODE[input.transitionKind] : 0,
    );
    gl.uniform1f(gl.getUniformLocation(this.mainProg, "u_phase"), input.transitionPhase);
    gl.uniform1f(gl.getUniformLocation(this.mainProg, "u_alphaA"), input.primaryAlpha);
    gl.uniform1f(gl.getUniformLocation(this.mainProg, "u_alphaB"), input.secondaryAlpha);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // B-Roll / PiP overlay layers
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.overlayProg);
    for (const pip of input.pipLayers) {
      if (!this.uploadSource(this.texPip, pip.video)) continue;
      let rx = 0;
      let ry = 0;
      let rw = 1;
      let rh = 1;
      if (pip.mode === "picture_in_picture") {
        const margin = 0.025;
        rw = pip.scale;
        rh = pip.scale;
        rx = pip.corner.endsWith("left") ? margin : 1 - rw - margin;
        ry = pip.corner.startsWith("top") ? margin : 1 - rh - margin;
      }
      gl.uniform4f(gl.getUniformLocation(this.overlayProg, "u_rect"), rx, ry, rw, rh);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texPip);
      gl.uniform1i(gl.getUniformLocation(this.overlayProg, "u_tex"), 0);
      gl.uniform1f(gl.getUniformLocation(this.overlayProg, "u_opacity"), 1);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    // Offscreen HTML text stage compositing
    if (input.textStageCanvas && this.uploadSource(this.texText, input.textStageCanvas)) {
      gl.uniform4f(gl.getUniformLocation(this.overlayProg, "u_rect"), 0, 0, 1, 1);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texText);
      gl.uniform1i(gl.getUniformLocation(this.overlayProg, "u_tex"), 0);
      gl.uniform1f(gl.getUniformLocation(this.overlayProg, "u_opacity"), 1);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.disposed = true;
    const { gl } = this;
    gl.deleteTexture(this.texA);
    gl.deleteTexture(this.texB);
    gl.deleteTexture(this.texPip);
    gl.deleteTexture(this.texText);
    gl.deleteBuffer(this.vbo);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.mainProg);
    gl.deleteProgram(this.overlayProg);
  }
}
