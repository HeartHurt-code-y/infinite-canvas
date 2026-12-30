import { useEffect, useRef, useState } from "react";
import { Activity, Camera, Copy, Download, FileJson, Plus, Radio, RefreshCw, Sparkles, Square, Trash2, Upload, Video, X } from "lucide-react";
import { isDesktopRuntime } from "../../lib/backend";
import {
  BONE_DESCRIPTORS,
  BONE_GROUPS,
  DIRECTOR_POSE_PRESETS,
  repairActorPose,
  type ActorPoseMap,
  type BoneGroupId,
  type BoneId,
} from "./boxRigging";
import {
  EASING_PRESETS,
  MOTION_PATH_KINDS,
  generatePresetMotionPath,
  resolveEasing,
  smoothMotionPath,
  type BoxKeyframe,
  type EasingPreset,
  type MotionPathKind,
} from "./boxAnimation";
import { downloadVcamDebugJson, vcamClient, type VcamStatusSnapshot } from "./boxVcam";
import { LocalMocapTracker, type MocapTelemetry } from "./boxMocap";
import type { BoxObject, Vec } from "./boxProject";

export type CompositionGuide = "none" | "thirds" | "golden" | "crosshair" | "safe";

export const COMPOSITION_GUIDES: readonly { readonly id: CompositionGuide; readonly label: string }[] = [
  { id: "none", label: "无参考线" },
  { id: "thirds", label: "三分构图" },
  { id: "golden", label: "黄金分割" },
  { id: "crosshair", label: "中心十字" },
  { id: "safe", label: "安全画框" },
];

export function BoxCompositionGuides({ guide }: { readonly guide: CompositionGuide }) {
  if (guide === "none") return null;
  return (
    <svg className="box-composition-guide" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {guide === "thirds" ? (
        <>
          <line x1="33.33" y1="0" x2="33.33" y2="100" />
          <line x1="66.66" y1="0" x2="66.66" y2="100" />
          <line x1="0" y1="33.33" x2="100" y2="33.33" />
          <line x1="0" y1="66.66" x2="100" y2="66.66" />
        </>
      ) : null}
      {guide === "golden" ? (
        <>
          <line x1="38.2" y1="0" x2="38.2" y2="100" />
          <line x1="61.8" y1="0" x2="61.8" y2="100" />
          <line x1="0" y1="38.2" x2="100" y2="38.2" />
          <line x1="0" y1="61.8" x2="100" y2="61.8" />
        </>
      ) : null}
      {guide === "crosshair" ? (
        <>
          <line x1="50" y1="0" x2="50" y2="100" />
          <line x1="0" y1="50" x2="100" y2="50" />
          <circle cx="50" cy="50" r="8" fill="none" />
        </>
      ) : null}
      {guide === "safe" ? (
        <>
          <rect x="5" y="5" width="90" height="90" fill="none" />
          <rect x="10" y="10" width="80" height="80" fill="none" strokeDasharray="2 2" />
        </>
      ) : null}
    </svg>
  );
}

/** 20 关节 SAM 3D 骨骼姿势编辑器（6 大分组 + 预设 + 一键姿态修复） */
export function BoxPoseEditorPanel({
  object,
  disabled,
  onChangePose,
}: {
  readonly object: BoxObject;
  readonly disabled: boolean;
  readonly onChangePose: (pose: ActorPoseMap) => void;
}) {
  const [group, setGroup] = useState<BoneGroupId>("body");
  const pose = object.pose ?? {};
  const bones = BONE_DESCRIPTORS.filter((b) => b.group === group);
  const toDeg = (rad: number) => Math.round((rad * 180) / Math.PI);
  const toRad = (deg: number) => Number(((deg * Math.PI) / 180).toFixed(3));

  const setAxis = (boneId: BoneId, axis: 0 | 1 | 2, deg: number) => {
    const prev: [number, number, number] = pose[boneId] ? [...pose[boneId]!] : [0, 0, 0];
    prev[axis] = toRad(deg);
    onChangePose({ ...pose, [boneId]: prev });
  };

  return (
    <section className="box-subpanel" aria-label="20 关节骨骼姿态编辑器">
      <div className="box-subpanel__head">
        <strong>骨骼姿势（20 关节）</strong>
        <div className="box-subpanel__actions">
          <button
            type="button"
            disabled={disabled}
            title="解剖极限角约束与脊柱平滑修复"
            onClick={() => onChangePose(repairActorPose(pose))}
          >
            <Sparkles size={12} /> 姿态修复
          </button>
          <button type="button" disabled={disabled} onClick={() => onChangePose({})}>
            重置
          </button>
        </div>
      </div>

      <div className="box-chip-row">
        {DIRECTOR_POSE_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            disabled={disabled}
            onClick={() => onChangePose({ ...preset.pose })}
          >
            {preset.label}
          </button>
        ))}
      </div>

      <div className="box-tabs-row" role="tablist" aria-label="骨骼分组">
        {BONE_GROUPS.map((g) => (
          <button
            key={g.id}
            type="button"
            role="tab"
            aria-selected={group === g.id}
            className={group === g.id ? "is-active" : undefined}
            onClick={() => setGroup(g.id)}
          >
            {g.label}
          </button>
        ))}
      </div>

      <div className="box-bone-list">
        {bones.map((bone) => {
          const rot = pose[bone.id] ?? [0, 0, 0];
          return (
            <div key={bone.id} className="box-bone-item">
              <span>{bone.label}</span>
              {(["X", "Y", "Z"] as const).map((axisLabel, axisIdx) => {
                const idx = axisIdx as 0 | 1 | 2;
                const minDeg = toDeg(bone.limits[idx][0]);
                const maxDeg = toDeg(bone.limits[idx][1]);
                const valDeg = toDeg(rot[idx]);
                return (
                  <label key={axisLabel}>
                    {axisLabel}
                    <input
                      type="range"
                      min={minDeg}
                      max={maxDeg}
                      step={1}
                      value={valDeg}
                      disabled={disabled}
                      onChange={(e) => setAxis(bone.id, idx, Number(e.target.value))}
                    />
                    <small>{valDeg}°</small>
                  </label>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** 关键帧 + 贝塞尔速度曲线 + 6 种运动路径面板 */
export function BoxKeyframeAndPathPanel({
  object,
  time,
  disabled,
  onUpdateObject,
  onSeek,
  onStartDrawPath,
}: {
  readonly object: BoxObject;
  readonly time: number;
  readonly disabled: boolean;
  readonly onUpdateObject: (patch: Partial<BoxObject>) => void;
  readonly onSeek: (t: number) => void;
  readonly onStartDrawPath: (kind: MotionPathKind) => void;
}) {
  const [easing, setEasing] = useState<EasingPreset>("smooth");
  const [bezier, setBezier] = useState<[number, number, number, number]>([0.22, 1, 0.36, 1]);
  const keyframes = object.keyframes ?? [];
  const curve = resolveEasing(easing, bezier);

  const addKeyframeAtCurrentTime = () => {
    const rounded = Number(time.toFixed(2));
    const kf: BoxKeyframe = {
      id: crypto.randomUUID(),
      time: rounded,
      position: [...object.position] as Vec,
      rotation: [...object.rotation] as Vec,
      scale: [...object.scale] as Vec,
      ...(object.fov !== undefined ? { fov: object.fov } : {}),
      ...(object.target ? { target: [...object.target] as Vec } : {}),
      ...(object.pose ? { pose: { ...object.pose } } : {}),
      easing,
      ...(easing === "custom" ? { bezier: [...bezier] as [number, number, number, number] } : {}),
    };
    const next = [...keyframes.filter((item) => Math.abs(item.time - rounded) > 0.04), kf].sort(
      (a, b) => a.time - b.time,
    );
    onUpdateObject({ keyframes: next });
  };

  return (
    <section className="box-subpanel" aria-label="关键帧与运动路径">
      <div className="box-subpanel__head">
        <strong>运动路径（6 种）</strong>
        <label className="box-inline-check">
          <input
            type="checkbox"
            checked={object.orientAlongPath !== false}
            disabled={disabled}
            onChange={(e) => onUpdateObject({ orientAlongPath: e.target.checked })}
          />
          沿路径朝向
        </label>
      </div>
      <div className="box-chip-row">
        {MOTION_PATH_KINDS.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={disabled}
            onClick={() => {
              if (item.id === "free" || item.id === "pencil") {
                onUpdateObject({ pathKind: item.id });
                onStartDrawPath(item.id);
              } else {
                const pts = generatePresetMotionPath(item.id, object.position, 4);
                onUpdateObject({ pathKind: item.id, path: pts });
              }
            }}
          >
            {item.label}
          </button>
        ))}
        {object.path && object.path.length > 2 ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onUpdateObject({ path: smoothMotionPath(object.path!, 2) })}
          >
            平滑路径
          </button>
        ) : null}
      </div>

      <div className="box-subpanel__head">
        <strong>关键帧 & 贝塞尔曲线</strong>
        <button type="button" disabled={disabled} onClick={addKeyframeAtCurrentTime}>
          <Plus size={12} /> 记帧 {time.toFixed(1)}s
        </button>
      </div>

      <div className="box-bezier-row">
        <svg className="box-bezier-preview" viewBox="-8 -8 116 116" aria-hidden="true">
          <rect x="0" y="0" width="100" height="100" fill="none" stroke="rgba(255,255,255,0.14)" />
          <line x1="0" y1="100" x2={curve[0] * 100} y2={(1 - curve[1]) * 100} stroke="#3fdafd66" strokeDasharray="3 2" />
          <line x1="100" y1="0" x2={curve[2] * 100} y2={(1 - curve[3]) * 100} stroke="#3fdafd66" strokeDasharray="3 2" />
          <path
            d={`M 0 100 C ${curve[0] * 100} ${(1 - curve[1]) * 100}, ${curve[2] * 100} ${(1 - curve[3]) * 100}, 100 0`}
            fill="none"
            stroke="#3fdafd"
            strokeWidth="2.5"
          />
        </svg>
        <div className="box-bezier-controls">
          <select
            aria-label="速度曲线"
            value={easing}
            disabled={disabled}
            onChange={(e) => {
              const next = e.target.value as EasingPreset;
              setEasing(next);
              if (next !== "custom") setBezier([...EASING_PRESETS[next].bezier] as [number, number, number, number]);
            }}
          >
            {Object.entries(EASING_PRESETS).map(([k, v]) => (
              <option key={k} value={k}>
                {v.label}
              </option>
            ))}
            <option value="custom">自定义贝塞尔</option>
          </select>
          {easing === "custom" ? (
            <div className="box-bezier-inputs">
              {(["x1", "y1", "x2", "y2"] as const).map((label, idx) => (
                <label key={label}>
                  {label}
                  <input
                    type="number"
                    min={idx % 2 === 0 ? 0 : -0.5}
                    max={idx % 2 === 0 ? 1 : 1.5}
                    step={0.05}
                    value={bezier[idx]}
                    onChange={(e) => {
                      const next = [...bezier] as [number, number, number, number];
                      next[idx] = Number(e.target.value) || 0;
                      setBezier(next);
                    }}
                  />
                </label>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      {keyframes.length > 0 ? (
        <ul className="box-kf-list">
          {keyframes.map((kf) => (
            <li key={kf.id}>
              <button type="button" onClick={() => onSeek(kf.time)}>
                {kf.time.toFixed(2)}s · {kf.easing}
              </button>
              <button
                type="button"
                aria-label="删除关键帧"
                disabled={disabled}
                onClick={() => onUpdateObject({ keyframes: keyframes.filter((item) => item.id !== kf.id) })}
              >
                <Trash2 size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="box-muted-note">调整时间轴与位姿后点击「记帧」即可生成多轨关键帧动画。</p>
      )}
    </section>
  );
}

/** 手机 Wi-Fi 虚拟相机（Phone VCam）+ 实时动捕（Mocap）+ 场景 JSON 导入抽屉 */
export function BoxDirectorLiveToolsModal({
  mode,
  selectedCamera,
  selectedActor,
  actorCount,
  currentTime,
  onClose,
  onApplyCameraPose,
  onApplyActorPose,
  onImportSceneJson,
  onError,
}: {
  readonly mode: "vcam" | "mocap" | "json";
  readonly selectedCamera: BoxObject | null;
  readonly selectedActor: BoxObject | null;
  readonly actorCount: number;
  readonly currentTime: number;
  readonly onClose: () => void;
  readonly onApplyCameraPose: (cameraId: string, patch: Partial<BoxObject>, recordKeyframeTime?: number) => void;
  readonly onApplyActorPose: (actorId: string, pose: ActorPoseMap, recordKeyframeTime?: number) => void;
  readonly onImportSceneJson: (raw: string) => void;
  readonly onError: (e: unknown) => void;
}) {
  // --- Phone VCam state ---
  const [vcam, setVcam] = useState<VcamStatusSnapshot | null>(null);
  const [vcamRecording, setVcamRecording] = useState(false);
  const [showVcamDebug, setShowVcamDebug] = useState(false);
  const [mainFps, setMainFps] = useState(60);
  const baseCameraRef = useRef<BoxObject | null>(selectedCamera);
  const vcamRecTimeRef = useRef(currentTime);

  // --- Mocap state ---
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackerRef = useRef<LocalMocapTracker | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [mocapRunning, setMocapRunning] = useState(false);
  const [mocapRecord, setMocapRecord] = useState(false);
  const [mocapTelemetry, setMocapTelemetry] = useState<MocapTelemetry | null>(null);
  const [onnxLabel, setOnnxLabel] = useState<string>("内置本地运动学解算");

  // --- JSON paste state ---
  const [jsonText, setJsonText] = useState("");

  useEffect(() => {
    if (selectedCamera) baseCameraRef.current = selectedCamera;
  }, [selectedCamera?.id]);

  // Poll Rust Phone VCam server when running
  useEffect(() => {
    if (mode !== "vcam" || !vcam?.running) return;
    let alive = true;
    let frames = 0;
    let fpsTick = performance.now();
    let raf = 0;
    const countFps = (now: number) => {
      if (!alive) return;
      frames++;
      if (now - fpsTick >= 1000) {
        setMainFps(frames);
        frames = 0;
        fpsTick = now;
      }
      raf = requestAnimationFrame(countFps);
    };
    raf = requestAnimationFrame(countFps);

    const timer = window.setInterval(() => {
      void vcamClient
        .poll()
        .then((snap) => {
          if (!alive) return;
          setVcam(snap);
          const cam = baseCameraRef.current;
          if (snap.connected && cam && !snap.lastPose.locked) {
            const p = snap.lastPose;
            const nextPos: Vec = [
              Number((cam.position[0] + p.dx).toFixed(2)),
              Number((cam.position[1] + p.dy).toFixed(2)),
              Number((cam.position[2] + p.dz).toFixed(2)),
            ];
            const nextRot: Vec = [
              Number(p.pitch.toFixed(3)),
              Number(p.yaw.toFixed(3)),
              p.lockHorizon ? 0 : Number(p.roll.toFixed(3)),
            ];
            let recT: number | undefined;
            if (vcamRecording) {
              vcamRecTimeRef.current = Number((vcamRecTimeRef.current + 0.1).toFixed(2));
              recT = vcamRecTimeRef.current;
            }
            onApplyCameraPose(cam.id, { position: nextPos, rotation: nextRot, fov: p.fov }, recT);
          }
        })
        .catch(() => undefined);
    }, 80);

    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.clearInterval(timer);
    };
  }, [mode, vcam?.running, vcamRecording, onApplyCameraPose]);

  // Cleanup webcam stream on unmount
  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, []);

  const startMocapLoop = (sourceKind: "camera" | "video") => {
    if (!trackerRef.current) trackerRef.current = new LocalMocapTracker();
    trackerRef.current.reset();
    setMocapRunning(true);
    let active = true;
    let lastRecAt = 0;
    let recCursor = currentTime;

    const tick = async () => {
      if (!active || !videoRef.current || !trackerRef.current) return;
      const sample = await trackerRef.current.sampleFrame(videoRef.current, sourceKind, actorCount);
      if (sample && selectedActor) {
        setMocapTelemetry(sample.telemetry);
        const now = performance.now();
        let recT: number | undefined;
        if (mocapRecord && now - lastRecAt >= 200) {
          lastRecAt = now;
          recCursor = Number((recCursor + 0.2).toFixed(2));
          recT = recCursor;
        }
        onApplyActorPose(selectedActor.id, sample.pose, recT);
      }
      if (active) window.setTimeout(() => { void tick(); }, 50);
    };
    void tick();
    return () => { active = false; };
  };

  const stopMocapRef = useRef<(() => void) | null>(null);

  const stopMocap = () => {
    stopMocapRef.current?.();
    stopMocapRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
      videoRef.current.removeAttribute("src");
    }
    setMocapRunning(false);
  };

  const startWebcamMocap = async () => {
    stopMocap();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 320, height: 240 }, audio: false });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
        stopMocapRef.current = startMocapLoop("camera");
      }
    } catch (err) {
      onError(err);
    }
  };

  const startVideoFileMocap = async (file: File) => {
    stopMocap();
    try {
      const url = URL.createObjectURL(file);
      if (videoRef.current) {
        videoRef.current.src = url;
        videoRef.current.loop = true;
        await videoRef.current.play();
        stopMocapRef.current = startMocapLoop("video");
      }
    } catch (err) {
      onError(err);
    }
  };

  return (
    <div className="box-live-modal" role="dialog" aria-label={mode === "vcam" ? "手机虚拟相机" : mode === "mocap" ? "实时动作捕捉" : "导入场景 JSON"}>
      <header className="box-live-modal__head">
        <strong>
          {mode === "vcam" ? "手机 Wi-Fi 虚拟相机 (Phone VCam)" : mode === "mocap" ? "实时动作捕捉 (Mocap)" : "粘贴 JSON 导入 3D 场景"}
        </strong>
        <button
          type="button"
          aria-label="关闭"
          onClick={() => {
            stopMocap();
            onClose();
          }}
        >
          <X size={15} />
        </button>
      </header>

      {mode === "vcam" ? (
        <div className="box-live-modal__body">
          {!isDesktopRuntime() ? (
            <p className="box-muted-note">Phone VCam 局域网服务仅在桌面应用中可用。</p>
          ) : (
            <>
              <div className="box-live-modal__row">
                {!vcam?.running ? (
                  <button
                    type="button"
                    className="box-primary"
                    onClick={() => {
                      void vcamClient.start().then(setVcam).catch(onError);
                    }}
                  >
                    <Radio size={14} /> 启动局域网虚拟相机服务
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setVcamRecording(false);
                      void vcamClient.stop().then(setVcam).catch(onError);
                    }}
                  >
                    <Square size={14} /> 停止服务
                  </button>
                )}
                <button
                  type="button"
                  disabled={!vcam?.running || !selectedCamera}
                  className={vcamRecording ? "is-recording" : undefined}
                  onClick={() => {
                    vcamRecTimeRef.current = currentTime;
                    setVcamRecording((v) => !v);
                  }}
                >
                  <Camera size={14} /> {vcamRecording ? "停止录制机位轨" : "录制到时间轴"}
                </button>
              </div>

              {vcam?.url ? (
                <div className="box-vcam-url">
                  <code>{vcam.url}</code>
                  <button
                    type="button"
                    onClick={() => void navigator.clipboard.writeText(vcam.url ?? "").catch(onError)}
                  >
                    <Copy size={13} /> 复制链接
                  </button>
                </div>
              ) : null}

              <p className="box-muted-note">
                手机与电脑连接同一 Wi-Fi，在手机浏览器打开上述地址即可用陀螺仪和触控实时操控当前机位（{selectedCamera ? `目标：${selectedCamera.name}` : "请先选中或添加机位"}）。
              </p>

              <button type="button" className="box-link-btn" onClick={() => setShowVcamDebug((v) => !v)}>
                <Activity size={13} /> {showVcamDebug ? "收起运镜卡顿调试面板" : "展开运镜卡顿调试面板"}
              </button>

              {showVcamDebug && vcam ? (
                <div className="box-vcam-debug">
                  <div><span>连接状态</span><strong>{vcam.connected ? "已连线" : "等待手机接入"}</strong></div>
                  <div><span>RTT 延迟</span><strong>{vcam.estimatedRttMs.toFixed(1)} ms</strong></div>
                  <div><span>采样间隔</span><strong>{vcam.sampleIntervalMs.toFixed(1)} ms</strong></div>
                  <div><span>抖动 Jitter</span><strong>{vcam.jitterMs.toFixed(1)} ms</strong></div>
                  <div><span>主线程帧率</span><strong>{mainFps} FPS</strong></div>
                  <div><span>收包总数</span><strong>{vcam.packetsReceived}</strong></div>
                  <button type="button" onClick={() => downloadVcamDebugJson(vcam, mainFps)}>
                    <Download size={12} /> 导出调试 JSON
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {mode === "mocap" ? (
        <div className="box-live-modal__body">
          {!selectedActor ? (
            <p className="box-muted-note">请先在场景中选中一个「角色」素体作为动捕绑定目标。</p>
          ) : null}
          {actorCount > 2 ? (
            <p className="box-warn-note">当前场景超过 2 名演员，多演员动捕已自动切换为尽力模式（优先驱动选中角色）。</p>
          ) : null}

          <video ref={videoRef} className="box-mocap-video" muted playsInline />

          <div className="box-live-modal__row">
            <button type="button" className="box-primary" disabled={!selectedActor} onClick={() => void startWebcamMocap()}>
              <Video size={14} /> 摄像头实时动捕
            </button>
            <label className="box-file-btn">
              <Upload size={14} /> 上传视频动捕
              <input
                type="file"
                accept="video/*"
                hidden
                disabled={!selectedActor}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.currentTarget.value = "";
                  if (f) void startVideoFileMocap(f);
                }}
              />
            </label>
            {mocapRunning ? (
              <button type="button" onClick={stopMocap}>
                <Square size={14} /> 停止
              </button>
            ) : null}
          </div>

          <div className="box-live-modal__row">
            <label className="box-inline-check">
              <input type="checkbox" checked={mocapRecord} onChange={(e) => setMocapRecord(e.target.checked)} />
              实时写入角色关键帧
            </label>
            <label className="box-file-btn">
              <RefreshCw size={13} /> 加载本地 MoveNet .onnx
              <input
                type="file"
                accept=".onnx"
                hidden
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.currentTarget.value = "";
                  if (!f) return;
                  try {
                    if (!trackerRef.current) trackerRef.current = new LocalMocapTracker();
                    await trackerRef.current.loadOnnxPoseModel(await f.arrayBuffer());
                    setOnnxLabel(`ONNX: ${f.name}`);
                  } catch (err) {
                    onError(err);
                  }
                }}
              />
            </label>
          </div>

          <p className="box-muted-note">
            引擎：{onnxLabel}
            {mocapTelemetry ? ` · ${mocapTelemetry.fps} FPS · 后端 ${mocapTelemetry.backend}` : ""}
          </p>
        </div>
      ) : null}

      {mode === "json" ? (
        <div className="box-live-modal__body">
          <textarea
            rows={7}
            placeholder='粘贴 3D-BOX 场景 JSON（包含 "objects" 与 "shots"）'
            value={jsonText}
            onChange={(e) => setJsonText(e.target.value)}
          />
          <div className="box-live-modal__row">
            <button
              type="button"
              className="box-primary"
              disabled={!jsonText.trim()}
              onClick={() => {
                onImportSceneJson(jsonText);
                onClose();
              }}
            >
              <FileJson size={14} /> 解析并导入场景
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
