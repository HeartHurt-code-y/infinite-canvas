import * as v from "valibot";
import { invokeDesktop } from "../../lib/ipc";

const posePacketSchema = v.object({
  yaw: v.number(),
  pitch: v.number(),
  roll: v.number(),
  dx: v.number(),
  dy: v.number(),
  dz: v.number(),
  fov: v.number(),
  lockHorizon: v.boolean(),
  locked: v.boolean(),
  clientTsMs: v.number(),
});

const vcamStatusSchema = v.object({
  running: v.boolean(),
  url: v.nullable(v.string()),
  lanIp: v.nullable(v.string()),
  port: v.nullable(v.number()),
  connected: v.boolean(),
  packetsReceived: v.number(),
  sampleIntervalMs: v.number(),
  estimatedRttMs: v.number(),
  jitterMs: v.number(),
  lastPacketAtMs: v.number(),
  lastPose: posePacketSchema,
});

export type VcamPosePacket = v.InferOutput<typeof posePacketSchema>;
export type VcamStatusSnapshot = v.InferOutput<typeof vcamStatusSchema>;

export const vcamClient = {
  start: () => invokeDesktop("start_vcam_server", vcamStatusSchema, {}),
  stop: () => invokeDesktop("stop_vcam_server", vcamStatusSchema, {}),
  poll: () => invokeDesktop("poll_vcam_state", vcamStatusSchema, {}),
};

/** 导出 Phone VCam 运镜卡顿调试报告 JSON（对齐 LibTV 隐藏调试面板导出） */
export function downloadVcamDebugJson(snapshot: VcamStatusSnapshot, mainThreadFps: number): void {
  const report = {
    protocol: "3dbox-vcam-debug/v1",
    exportedAt: new Date().toISOString(),
    url: snapshot.url,
    connected: snapshot.connected,
    packetsReceived: snapshot.packetsReceived,
    sampleIntervalMs: Math.round(snapshot.sampleIntervalMs * 100) / 100,
    estimatedRttMs: Math.round(snapshot.estimatedRttMs * 100) / 100,
    jitterMs: Math.round(snapshot.jitterMs * 100) / 100,
    mainThreadFps,
    lastPose: snapshot.lastPose,
  };
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `vcam-debug-${Date.now()}.json`;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}
