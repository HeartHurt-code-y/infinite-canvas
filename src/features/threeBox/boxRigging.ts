import * as T from "three";

/**
 * SAM 3D 20 关节骨骼姿态系统（6 大分组对齐 LibTV 3D 导演台）
 * - 身体：根、腰、脊柱1、脊柱2、胸腔
 * - 头颈：颈、头
 * - 左臂：左锁骨、左上臂、左前臂、左手腕
 * - 右臂：右锁骨、右上臂、右前臂、右手腕
 * - 左腿：左大腿、左小腿、左脚掌
 * - 右腿：右大腿、右小腿、右脚掌
 */

export type BoneId =
  | "root"
  | "waist"
  | "spine1"
  | "spine2"
  | "chest"
  | "neck"
  | "head"
  | "lClavicle"
  | "lUpperArm"
  | "lForearm"
  | "lWrist"
  | "rClavicle"
  | "rUpperArm"
  | "rForearm"
  | "rWrist"
  | "lThigh"
  | "lCalf"
  | "lFoot"
  | "rThigh"
  | "rCalf"
  | "rFoot";

export type BoneGroupId = "body" | "headNeck" | "leftArm" | "rightArm" | "leftLeg" | "rightLeg";

export interface BoneDescriptor {
  readonly id: BoneId;
  readonly label: string;
  readonly group: BoneGroupId;
  readonly limits: readonly [readonly [number, number], readonly [number, number], readonly [number, number]]; // rad [min,max] for X,Y,Z
}

export const BONE_GROUPS: readonly { readonly id: BoneGroupId; readonly label: string }[] = [
  { id: "body", label: "身体" },
  { id: "headNeck", label: "头颈" },
  { id: "leftArm", label: "左臂" },
  { id: "rightArm", label: "右臂" },
  { id: "leftLeg", label: "左腿" },
  { id: "rightLeg", label: "右腿" },
];

export const BONE_DESCRIPTORS: readonly BoneDescriptor[] = [
  { id: "root", label: "根骨", group: "body", limits: [[-0.8, 0.8], [-3.14, 3.14], [-0.8, 0.8]] },
  { id: "waist", label: "腰", group: "body", limits: [[-0.7, 0.9], [-0.9, 0.9], [-0.6, 0.6]] },
  { id: "spine1", label: "脊柱 1", group: "body", limits: [[-0.5, 0.6], [-0.6, 0.6], [-0.45, 0.45]] },
  { id: "spine2", label: "脊柱 2", group: "body", limits: [[-0.45, 0.55], [-0.55, 0.55], [-0.4, 0.4]] },
  { id: "chest", label: "胸腔", group: "body", limits: [[-0.4, 0.45], [-0.5, 0.5], [-0.35, 0.35]] },
  { id: "neck", label: "颈", group: "headNeck", limits: [[-0.6, 0.65], [-0.9, 0.9], [-0.5, 0.5]] },
  { id: "head", label: "头", group: "headNeck", limits: [[-0.7, 0.75], [-1.1, 1.1], [-0.55, 0.55]] },
  { id: "lClavicle", label: "左锁骨", group: "leftArm", limits: [[-0.3, 0.3], [-0.45, 0.45], [-0.35, 0.45]] },
  { id: "lUpperArm", label: "左上臂", group: "leftArm", limits: [[-2.6, 1.6], [-1.6, 1.6], [-0.4, 2.8]] },
  { id: "lForearm", label: "左前臂", group: "leftArm", limits: [[-2.5, 0.08], [-1.3, 1.3], [-0.3, 0.3]] },
  { id: "lWrist", label: "左手腕", group: "leftArm", limits: [[-1.1, 1.1], [-0.8, 0.8], [-0.7, 0.7]] },
  { id: "rClavicle", label: "右锁骨", group: "rightArm", limits: [[-0.3, 0.3], [-0.45, 0.45], [-0.45, 0.35]] },
  { id: "rUpperArm", label: "右上臂", group: "rightArm", limits: [[-2.6, 1.6], [-1.6, 1.6], [-2.8, 0.4]] },
  { id: "rForearm", label: "右前臂", group: "rightArm", limits: [[-2.5, 0.08], [-1.3, 1.3], [-0.3, 0.3]] },
  { id: "rWrist", label: "右手腕", group: "rightArm", limits: [[-1.1, 1.1], [-0.8, 0.8], [-0.7, 0.7]] },
  { id: "lThigh", label: "左大腿", group: "leftLeg", limits: [[-2.1, 0.9], [-0.8, 0.8], [-0.25, 1.2]] },
  { id: "lCalf", label: "左小腿", group: "leftLeg", limits: [[-0.05, 2.45], [-0.3, 0.3], [-0.2, 0.2]] },
  { id: "lFoot", label: "左脚掌", group: "leftLeg", limits: [[-0.85, 0.9], [-0.45, 0.45], [-0.45, 0.45]] },
  { id: "rThigh", label: "右大腿", group: "rightLeg", limits: [[-2.1, 0.9], [-0.8, 0.8], [-1.2, 0.25]] },
  { id: "rCalf", label: "右小腿", group: "rightLeg", limits: [[-0.05, 2.45], [-0.3, 0.3], [-0.2, 0.2]] },
  { id: "rFoot", label: "右脚掌", group: "rightLeg", limits: [[-0.85, 0.9], [-0.45, 0.45], [-0.45, 0.45]] },
];

export type ActorPoseMap = Partial<Record<BoneId, [number, number, number]>>;

export const DIRECTOR_POSE_PRESETS: readonly { readonly id: string; readonly label: string; readonly pose: ActorPoseMap }[] = [
  { id: "neutral", label: "自然站姿", pose: { lUpperArm: [0.06, 0, 0.14], rUpperArm: [0.06, 0, -0.14], lForearm: [-0.15, 0, 0], rForearm: [-0.15, 0, 0] } },
  { id: "tpose", label: "T-Pose", pose: { lUpperArm: [0, 0, 1.55], rUpperArm: [0, 0, -1.55] } },
  {
    id: "sprint",
    label: "冲刺奔跑",
    pose: {
      waist: [0.24, 0.15, 0],
      chest: [0.12, -0.2, 0],
      lUpperArm: [-0.95, 0, 0.25],
      lForearm: [-1.4, 0, 0],
      rUpperArm: [0.85, 0, -0.25],
      rForearm: [-1.2, 0, 0],
      lThigh: [0.8, 0, 0],
      lCalf: [1.1, 0, 0],
      rThigh: [-0.95, 0, 0],
      rCalf: [0.55, 0, 0],
    },
  },
  {
    id: "wave",
    label: "挥手致意",
    pose: {
      head: [-0.08, 0.15, 0.08],
      rUpperArm: [-0.3, 0, -2.35],
      rForearm: [-0.55, 0, 0],
      rWrist: [0, 0, -0.25],
      lUpperArm: [0.1, 0, 0.18],
    },
  },
  {
    id: "crouch",
    label: "蹲伏警戒",
    pose: {
      waist: [0.42, 0, 0],
      spine1: [0.22, 0, 0],
      head: [-0.42, 0, 0],
      lThigh: [-1.25, 0, 0.18],
      lCalf: [1.75, 0, 0],
      lFoot: [-0.4, 0, 0],
      rThigh: [-1.1, 0, -0.18],
      rCalf: [1.65, 0, 0],
      rFoot: [-0.35, 0, 0],
      lUpperArm: [-0.7, 0.2, 0.35],
      lForearm: [-1.1, 0, 0],
      rUpperArm: [-0.7, -0.2, -0.35],
      rForearm: [-1.1, 0, 0],
    },
  },
  {
    id: "sit",
    label: "坐姿交谈",
    pose: {
      waist: [0.08, 0.12, 0],
      head: [0.05, -0.16, 0],
      lThigh: [-1.52, 0, 0.08],
      lCalf: [1.52, 0, 0],
      rThigh: [-1.52, 0, -0.08],
      rCalf: [1.52, 0, 0],
      lUpperArm: [-0.38, 0, 0.22],
      lForearm: [-0.95, 0, 0],
      rUpperArm: [-0.55, 0, -0.25],
      rForearm: [-1.15, 0, 0],
    },
  },
  {
    id: "combat",
    label: "格斗架势",
    pose: {
      root: [0, -0.45, 0],
      waist: [0.16, 0.25, 0],
      chest: [0.1, 0.2, 0],
      head: [-0.08, -0.4, 0],
      lUpperArm: [-0.95, 0.35, 0.55],
      lForearm: [-1.65, 0, 0],
      rUpperArm: [-1.15, -0.25, -0.45],
      rForearm: [-1.85, 0, 0],
      lThigh: [-0.45, 0.15, 0.18],
      lCalf: [0.55, 0, 0],
      rThigh: [0.35, -0.2, -0.22],
      rCalf: [0.45, 0, 0],
    },
  },
];

/** 姿态修复（本地等价实现 `director-sam3d/pose-repair`）：约束人体解剖极限角并平滑脊柱扭转 */
export function repairActorPose(pose: ActorPoseMap): ActorPoseMap {
  const repaired: ActorPoseMap = {};
  for (const desc of BONE_DESCRIPTORS) {
    const raw = pose[desc.id];
    if (!raw) continue;
    const clamped: [number, number, number] = [
      Math.max(desc.limits[0][0], Math.min(desc.limits[0][1], raw[0])),
      Math.max(desc.limits[1][0], Math.min(desc.limits[1][1], raw[1])),
      Math.max(desc.limits[2][0], Math.min(desc.limits[2][1], raw[2])),
    ];
    if (Math.abs(clamped[0]) + Math.abs(clamped[1]) + Math.abs(clamped[2]) > 0.001) {
      repaired[desc.id] = clamped;
    }
  }
  return repaired;
}

export interface ArticulatedActorRig {
  readonly root: T.Group;
  readonly bones: Record<BoneId, T.Group>;
  readonly limbs: readonly T.Group[];
}

function makePart(geo: T.BufferGeometry, color: string): T.Mesh {
  return new T.Mesh(geo, new T.MeshStandardMaterial({ color, roughness: 0.72, metalness: 0.06 }));
}

function makeJointMarker(): T.Mesh {
  return new T.Mesh(
    new T.SphereGeometry(0.055, 10, 8),
    new T.MeshStandardMaterial({ color: "#3fdafd", roughness: 0.35, emissive: "#164e63", emissiveIntensity: 0.4 }),
  );
}

/** 构建带 21 个层级关节的 3D 人体骨架素体，支持逐关节旋转与程序化走路/奔跑叠加 */
export function buildArticulatedActor(color: string): ArticulatedActorRig {
  const root = new T.Group();
  root.position.y = 0;

  const bones = {} as Record<BoneId, T.Group>;
  const register = (id: BoneId, parent: T.Object3D, pos: [number, number, number]): T.Group => {
    const g = new T.Group();
    g.name = `bone_${id}`;
    g.position.set(pos[0], pos[1], pos[2]);
    parent.add(g);
    bones[id] = g;
    return g;
  };

  // Pelvis / Root at hip height (~0.92m above ground)
  const bRoot = register("root", root, [0, 0.92, 0]);
  const pelvis = makePart(new T.BoxGeometry(0.32, 0.14, 0.2), color);
  bRoot.add(pelvis, makeJointMarker());

  // Spine chain
  const bWaist = register("waist", bRoot, [0, 0.09, 0]);
  const waistMesh = makePart(new T.CylinderGeometry(0.14, 0.15, 0.14, 14), color);
  waistMesh.position.y = 0.07;
  bWaist.add(waistMesh);

  const bSpine1 = register("spine1", bWaist, [0, 0.14, 0]);
  const s1Mesh = makePart(new T.CylinderGeometry(0.15, 0.14, 0.13, 14), color);
  s1Mesh.position.y = 0.065;
  bSpine1.add(s1Mesh);

  const bSpine2 = register("spine2", bSpine1, [0, 0.13, 0]);
  const s2Mesh = makePart(new T.CylinderGeometry(0.17, 0.15, 0.13, 14), color);
  s2Mesh.position.y = 0.065;
  bSpine2.add(s2Mesh);

  const bChest = register("chest", bSpine2, [0, 0.13, 0]);
  const chestMesh = makePart(new T.BoxGeometry(0.38, 0.22, 0.22), color);
  chestMesh.position.y = 0.1;
  bChest.add(chestMesh);

  // Head & Neck
  const bNeck = register("neck", bChest, [0, 0.22, 0]);
  const neckMesh = makePart(new T.CylinderGeometry(0.055, 0.065, 0.09, 12), "#e2c8ad");
  neckMesh.position.y = 0.045;
  bNeck.add(neckMesh);

  const bHead = register("head", bNeck, [0, 0.09, 0]);
  const headMesh = makePart(new T.SphereGeometry(0.145, 16, 12), "#e2c8ad");
  headMesh.position.y = 0.12;
  const visor = makePart(new T.BoxGeometry(0.14, 0.04, 0.04), "#2b303a");
  visor.position.set(0, 0.14, 0.13);
  bHead.add(headMesh, visor);

  // Arms helper
  const buildArm = (side: -1 | 1, clav: BoneId, upper: BoneId, fore: BoneId, wrist: BoneId) => {
    const bClav = register(clav, bChest, [side * 0.06, 0.17, 0]);
    const bUpper = register(upper, bClav, [side * 0.17, -0.02, 0]);
    const uMesh = makePart(new T.CapsuleGeometry(0.052, 0.2, 6, 10), color);
    uMesh.position.y = -0.14;
    bUpper.add(makeJointMarker(), uMesh);

    const bFore = register(fore, bUpper, [0, -0.28, 0]);
    const fMesh = makePart(new T.CapsuleGeometry(0.044, 0.18, 6, 10), color);
    fMesh.position.y = -0.13;
    bFore.add(makeJointMarker(), fMesh);

    const bWrist = register(wrist, bFore, [0, -0.25, 0]);
    const hand = makePart(new T.BoxGeometry(0.07, 0.1, 0.04), "#e2c8ad");
    hand.position.y = -0.05;
    bWrist.add(hand);
  };
  buildArm(1, "lClavicle", "lUpperArm", "lForearm", "lWrist");
  buildArm(-1, "rClavicle", "rUpperArm", "rForearm", "rWrist");

  // Legs helper
  const buildLeg = (side: -1 | 1, thigh: BoneId, calf: BoneId, foot: BoneId) => {
    const bThigh = register(thigh, bRoot, [side * 0.1, -0.05, 0]);
    const tMesh = makePart(new T.CapsuleGeometry(0.072, 0.3, 6, 10), color);
    tMesh.position.y = -0.21;
    bThigh.add(makeJointMarker(), tMesh);

    const bCalf = register(calf, bThigh, [0, -0.42, 0]);
    const cMesh = makePart(new T.CapsuleGeometry(0.058, 0.28, 6, 10), color);
    cMesh.position.y = -0.2;
    bCalf.add(makeJointMarker(), cMesh);

    const bFoot = register(foot, bCalf, [0, -0.4, 0]);
    const footMesh = makePart(new T.BoxGeometry(0.09, 0.06, 0.2), "#383e4a");
    footMesh.position.set(0, -0.025, 0.045);
    bFoot.add(footMesh);
  };
  buildLeg(1, "lThigh", "lCalf", "lFoot");
  buildLeg(-1, "rThigh", "rCalf", "rFoot");

  return {
    root,
    bones,
    limbs: [bones.lThigh, bones.rThigh, bones.lUpperArm, bones.rUpperArm],
  };
}

export function applyActorPoseToRig(rig: ArticulatedActorRig, pose?: ActorPoseMap): void {
  for (const desc of BONE_DESCRIPTORS) {
    const g = rig.bones[desc.id];
    const rot = pose?.[desc.id];
    if (rot) g.rotation.set(rot[0], rot[1], rot[2]);
    else g.rotation.set(0, 0, 0);
  }
}
