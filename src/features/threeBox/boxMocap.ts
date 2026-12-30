import type { ActorPoseMap } from "./boxRigging";

/**
 * 3D 导演台实时动作捕捉（Mocap）引擎
 * - 支持摄像头实时捕捉与上传视频文件捕捉
 * - 零外网依赖：默认内置纯本地亮区运动重心 + 肢体象限运动学解算器
 * - 同时预留 onnxruntime-web 本地 MoveNet/Pose ONNX 模型加载槽位（用户指定本机 .onnx 模型即自动切换神经网络关键点推理）
 */

export interface MocapTelemetry {
  readonly running: boolean;
  readonly sourceKind: "camera" | "video" | null;
  readonly backend: "kinematic-flow" | "onnx-pose";
  readonly fps: number;
  readonly detectedActors: number;
  readonly multiActorFallback: boolean;
}

export class LocalMocapTracker {
  private readonly canvas = document.createElement("canvas");
  private readonly ctx: CanvasRenderingContext2D | null;
  private prevLuma: Uint8ClampedArray | null = null;
  private smoothPose = {
    headYaw: 0,
    headPitch: 0,
    torsoLean: 0,
    lArmRaise: 0.15,
    rArmRaise: -0.15,
    lLegSwing: 0,
    rLegSwing: 0,
  };
  private frameTimes: number[] = [];
  private onnxSession: { run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array }>> } | null = null;
  private onnxInputName = "input";

  constructor() {
    this.canvas.width = 96;
    this.canvas.height = 72;
    this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
  }

  async loadOnnxPoseModel(modelBytes: ArrayBuffer): Promise<void> {
    const ort = await import("onnxruntime-web");
    const session = await ort.InferenceSession.create(new Uint8Array(modelBytes));
    this.onnxSession = session as unknown as typeof this.onnxSession;
    this.onnxInputName = session.inputNames[0] ?? "input";
  }

  get backend(): "kinematic-flow" | "onnx-pose" {
    return this.onnxSession ? "onnx-pose" : "kinematic-flow";
  }

  /** 对当前视频帧执行单帧姿态捕捉并返回 20 关节姿态映射 + 遥测 */
  async sampleFrame(video: HTMLVideoElement, sourceKind: "camera" | "video", targetActorCount = 1): Promise<{
    readonly pose: ActorPoseMap;
    readonly telemetry: MocapTelemetry;
  } | null> {
    if (!this.ctx || video.readyState < 2 || video.videoWidth === 0) return null;
    const now = performance.now();
    this.frameTimes.push(now);
    while (this.frameTimes.length > 0 && now - this.frameTimes[0]! > 1000) this.frameTimes.shift();

    const w = this.canvas.width;
    const h = this.canvas.height;
    this.ctx.drawImage(video, 0, 0, w, h);
    const img = this.ctx.getImageData(0, 0, w, h).data;

    // 尝试本机 ONNX MoveNet 17-keypoint 推理（如果用户加载了 .onnx）
    if (this.onnxSession) {
      try {
        const ort = await import("onnxruntime-web");
        const input = new Float32Array(192 * 192 * 3);
        const tmp = document.createElement("canvas");
        tmp.width = 192; tmp.height = 192;
        const tctx = tmp.getContext("2d");
        if (tctx) {
          tctx.drawImage(video, 0, 0, 192, 192);
          const px = tctx.getImageData(0, 0, 192, 192).data;
          for (let i = 0; i < 192 * 192; i++) {
            input[i * 3] = px[i * 4]! / 255;
            input[i * 3 + 1] = px[i * 4 + 1]! / 255;
            input[i * 3 + 2] = px[i * 4 + 2]! / 255;
          }
          const tensor = new ort.Tensor("float32", input, [1, 192, 192, 3]);
          const outputs = await this.onnxSession.run({ [this.onnxInputName]: tensor });
          const firstKey = Object.keys(outputs)[0];
          const kps = firstKey ? outputs[firstKey]?.data : undefined;
          if (kps && kps.length >= 51) {
            return {
              pose: keypoints17ToActorPose(kps),
              telemetry: {
                running: true,
                sourceKind,
                backend: "onnx-pose",
                fps: this.frameTimes.length,
                detectedActors: Math.max(1, targetActorCount),
                multiActorFallback: targetActorCount > 2,
              },
            };
          }
        }
      } catch {
        // ONNX 单帧失败自动回落到本地运动学解算
      }
    }

    // 帧差运动能量分布：分上/左臂/右臂/下肢四个象限驱动骨骼关节
    const luma = new Uint8ClampedArray(w * h);
    let sumX = 0, sumY = 0, totalMotion = 0;
    let lArmE = 0, lArmY = 0, rArmE = 0, rArmY = 0;
    let lLegE = 0, rLegE = 0;

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = y * w + x;
        const lum = Math.round(img[p * 4]! * 0.299 + img[p * 4 + 1]! * 0.587 + img[p * 4 + 2]! * 0.114);
        luma[p] = lum;
        const diff = this.prevLuma ? Math.abs(lum - this.prevLuma[p]!) : 0;
        if (diff > 18) {
          const weight = diff / 255;
          sumX += (x / w - 0.5) * weight;
          sumY += (y / h - 0.5) * weight;
          totalMotion += weight;
          if (y < h * 0.65) {
            if (x < w * 0.42) { lArmE += weight; lArmY += (1 - y / (h * 0.65)) * weight; }
            else if (x > w * 0.58) { rArmE += weight; rArmY += (1 - y / (h * 0.65)) * weight; }
          } else {
            if (x < w * 0.5) lLegE += weight;
            else rLegE += weight;
          }
        }
      }
    }
    this.prevLuma = luma;

    const alpha = 0.22;
    const normX = totalMotion > 0.5 ? Math.max(-1, Math.min(1, (sumX / totalMotion) * 2.8)) : 0;
    const normY = totalMotion > 0.5 ? Math.max(-1, Math.min(1, (sumY / totalMotion) * 2.2)) : 0;
    const lRaise = lArmE > 0.2 ? Math.min(2.4, 0.2 + (lArmY / lArmE) * 2.1) : 0.16;
    const rRaise = rArmE > 0.2 ? -Math.min(2.4, 0.2 + (rArmY / rArmE) * 2.1) : -0.16;
    const phase = now * 0.008;
    const legDelta = lLegE + rLegE > 0.35 ? Math.sin(phase) * Math.min(0.85, (lLegE + rLegE) * 0.08) : 0;

    this.smoothPose.headYaw += (normX * 0.7 - this.smoothPose.headYaw) * alpha;
    this.smoothPose.headPitch += (normY * 0.45 - this.smoothPose.headPitch) * alpha;
    this.smoothPose.torsoLean += (normX * 0.28 - this.smoothPose.torsoLean) * alpha;
    this.smoothPose.lArmRaise += (lRaise - this.smoothPose.lArmRaise) * alpha;
    this.smoothPose.rArmRaise += (rRaise - this.smoothPose.rArmRaise) * alpha;
    this.smoothPose.lLegSwing += (legDelta - this.smoothPose.lLegSwing) * 0.28;
    this.smoothPose.rLegSwing += (-legDelta - this.smoothPose.rLegSwing) * 0.28;

    const pose: ActorPoseMap = {
      waist: [Math.abs(this.smoothPose.torsoLean) * 0.35, this.smoothPose.headYaw * 0.35, this.smoothPose.torsoLean],
      head: [this.smoothPose.headPitch, this.smoothPose.headYaw, 0],
      lUpperArm: [-this.smoothPose.lArmRaise * 0.35, 0, this.smoothPose.lArmRaise],
      lForearm: [-Math.max(0.1, this.smoothPose.lArmRaise * 0.55), 0, 0],
      rUpperArm: [this.smoothPose.rArmRaise * 0.35, 0, this.smoothPose.rArmRaise],
      rForearm: [-Math.max(0.1, -this.smoothPose.rArmRaise * 0.55), 0, 0],
      lThigh: [this.smoothPose.lLegSwing, 0, 0],
      lCalf: [Math.max(0, -this.smoothPose.lLegSwing * 0.9), 0, 0],
      rThigh: [this.smoothPose.rLegSwing, 0, 0],
      rCalf: [Math.max(0, -this.smoothPose.rLegSwing * 0.9), 0, 0],
    };

    return {
      pose,
      telemetry: {
        running: true,
        sourceKind,
        backend: "kinematic-flow",
        fps: this.frameTimes.length,
        detectedActors: Math.max(1, targetActorCount),
        multiActorFallback: targetActorCount > 2,
      },
    };
  }

  reset(): void {
    this.prevLuma = null;
    this.frameTimes = [];
  }
}

function keypoints17ToActorPose(kps: Float32Array): ActorPoseMap {
  // MoveNet order: 0 nose, 5 lShoulder, 6 rShoulder, 7 lElbow, 8 rElbow, 9 lWrist, 10 rWrist, 11 lHip, 12 rHip, 13 lKnee, 14 rKnee
  const pt = (idx: number) => ({ y: kps[idx * 3] ?? 0.5, x: kps[idx * 3 + 1] ?? 0.5 });
  const angleZ = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.atan2(b.x - a.x, b.y - a.y);
  const ls = pt(5), rs = pt(6), le = pt(7), re = pt(8), lw = pt(9), rw = pt(10);
  const lh = pt(11), rh = pt(12), lk = pt(13), rk = pt(14);
  const nose = pt(0);
  const midShoulderX = (ls.x + rs.x) * 0.5;
  return {
    head: [0, (nose.x - midShoulderX) * 2.2, 0],
    lUpperArm: [0, 0, Math.max(-0.4, Math.min(2.6, angleZ(ls, le)))],
    lForearm: [-Math.max(0, Math.min(2.2, Math.abs(angleZ(le, lw) - angleZ(ls, le)))), 0, 0],
    rUpperArm: [0, 0, Math.max(-2.6, Math.min(0.4, angleZ(rs, re)))],
    rForearm: [-Math.max(0, Math.min(2.2, Math.abs(angleZ(re, rw) - angleZ(rs, re)))), 0, 0],
    lThigh: [(lk.x - lh.x) * 2.2, 0, 0],
    rThigh: [(rk.x - rh.x) * 2.2, 0, 0],
  };
}
