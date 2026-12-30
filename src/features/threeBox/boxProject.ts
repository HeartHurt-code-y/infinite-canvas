import * as v from "valibot";
import { backendErrorMessage, generationClient, loadProviderCatalog, textGenerationClient, type PromptReferenceInput } from "../../lib/backend";
import { isTextGenerationModel } from "../workspace/workspaceModel";
import type { ActorPoseMap } from "./boxRigging";
import type { BoxKeyframe, MotionPathKind } from "./boxAnimation";
import type { SplatQuality } from "./boxGaussianSplat";

export const ratios = ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"] as const;
export const kinds = ["sphere", "box", "pyramid", "cylinder", "torus", "cone", "actor", "sun", "point", "spot", "camera", "glb", "splat"] as const;
export const actorMotions = { idle: "静止", walk: "行走", run: "跑步", gesture: "挥手", turn: "转身" } as const;

export interface ActorPreset {
  readonly id: string;
  readonly label: string;
  readonly scale: Vec;
  readonly color: string;
}

export const ACTOR_PRESETS: readonly ActorPreset[] = [
  { id: "male", label: "男性素体", scale: [1, 1.04, 1], color: "#d7dde6" },
  { id: "female", label: "女性素体", scale: [0.88, 0.96, 0.88], color: "#ead9dc" },
  { id: "broad", label: "宽厚素体", scale: [1.26, 1.02, 1.18], color: "#d2d4cc" },
  { id: "athletic", label: "健壮素体", scale: [1.14, 1.08, 1.06], color: "#cbd5df" },
  { id: "slim", label: "纤细素体", scale: [0.78, 1.02, 0.78], color: "#e5e3ec" },
  { id: "teen", label: "少年素体", scale: [0.84, 0.88, 0.84], color: "#d7e6e0" },
  { id: "child", label: "儿童素体", scale: [0.7, 0.68, 0.7], color: "#efe4cf" },
  { id: "chibi", label: "二头身", scale: [0.92, 0.56, 0.92], color: "#f1d9c9" },
] as const;

export const OFFICIAL_SCENE_PRESETS: readonly { readonly title: string; readonly prompt: string }[] = [
  { title: "金色沙丘", prompt: "广袤的金色沙漠沙丘，黄昏低角度逆光。两名旅人沿沙脊行走，机位先高空大远景俯拍沙纹与长影，再推近至侧逆光中景跟拍。" },
  { title: "雪山日出", prompt: "皑皑雪山山脊与云海，日出金色主光照亮山峰。登山者站在岩脊远眺，机位沿弧线低空环绕拉升展示宏阔景深。" },
  { title: "银河荒原", prompt: "夜幕下的荒原与嶙峋巨石，微弱星光与冷色月光交织。孤独探索者提灯前行，机位缓慢低角度推进并上摇。" },
  { title: "江南小镇", prompt: "青石板河岸、石拱桥与白墙黛瓦沿河排布。游船与桥上行人交错，一镜到底低机位沿河面掠过并穿过桥洞。" },
  { title: "温馨客厅", prompt: "现代暖光客厅，落地窗透入斜阳，沙发、茶几、书架错落摆放。两人在沙发区对话，安排全景交代与正反打过肩机位。" },
  { title: "西部荒漠", prompt: "荒凉西部小镇木屋主街，午后烈日投射硬阴影。两名牛仔在街道两端对峙，先全景对称构图再切低机位特写推进。" },
  { title: "都市街景", prompt: "雨后霓虹都市十字路口，高楼林立、车流与斑马线交错。主角穿过人行道，机位贴地侧跟后拉高俯瞰街区。" },
  { title: "阳光教室", prompt: "午后窗边教室，课桌椅矩阵整齐排列，讲台与黑板位于前方。斜阳洒满靠窗座位，机位从走廊慢推入室内。" },
  { title: "复古快餐店", prompt: "美式复古霓虹快餐店，卡座、吧台与落地窗。两名角色在窗边卡座密谈，机位从窗外缓慢推近穿入室内。" },
  { title: "阴森老宅", prompt: "哥特式幽暗老宅大厅，旋转楼梯、高窗与摇曳聚光。探访者缓步上楼，机位低角度仰拍制造压迫空间感。" },
  { title: "咖啡厅", prompt: "街角玻璃咖啡厅，木质吧台与暖色吊灯。顾客在靠窗小桌翻阅笔记本，机位缓慢横移透过玻璃景深构图。" },
  { title: "太空舱", prompt: "科幻环形太空舱内部，控制台、舷窗与冷色点光源。宇航员在舱室中巡检，机位沿通道缓慢滑轨推进。" },
  { title: "废弃工厂", prompt: "高挑工业废弃厂房，钢梁、立柱与破窗丁达尔光束。追逐戏两人在立柱间穿梭，安排多机位快速切换调度。" },
] as const;
export type Kind = typeof kinds[number];
export type Ratio = typeof ratios[number];
export type Vec = [number, number, number];
const number = v.pipe(v.number(), v.finite(), v.minValue(-10000), v.maxValue(10000));
const vec = v.tuple([number, number, number]);
const name = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(150));
const partEditSchema = v.object({
  path: v.pipe(v.string(), v.regex(/^\d+(?:\/\d+)*$/), v.maxLength(220)),
  name: v.optional(name), hidden: v.optional(v.boolean()), removed: v.optional(v.boolean()),
});
export type PartEdit = v.InferOutput<typeof partEditSchema>;
export interface AssetPart { path: string; parent: string | null; label: string }
const objectSchema = v.object({
  id: name, name, kind: v.picklist(kinds), position: vec, rotation: vec, scale: vec,
  color: v.pipe(v.string(), v.regex(/^#[0-9a-fA-F]{6}$/)), hidden: v.optional(v.boolean()),
  path: v.optional(v.pipe(v.array(vec), v.maxLength(240))), blobKey: v.optional(name),
  target: v.optional(vec), fov: v.optional(v.pipe(number, v.minValue(10), v.maxValue(120))),
  aimPath: v.optional(v.pipe(v.array(vec), v.maxLength(240))),
  motion: v.optional(v.picklist(["idle", "walk", "run", "gesture", "turn"])),
  parts: v.optional(v.pipe(v.array(partEditSchema), v.maxLength(5000))),
  pose: v.optional(v.record(v.string(), vec)),
  orientAlongPath: v.optional(v.boolean()),
  pathKind: v.optional(v.picklist(["free", "pencil", "pen", "circle", "line", "rect"])),
  keyframes: v.optional(v.array(v.any())),
  splatQuality: v.optional(v.picklist(["smooth", "standard", "high"])),
  splatShowCollision: v.optional(v.boolean()),
  splatFileName: v.optional(v.string()),
});
export const sceneSchema = v.object({
  objects: v.pipe(v.array(objectSchema), v.maxLength(250)),
  shots: v.pipe(v.array(v.object({ id: name, name, cameraId: name,
    seconds: v.pipe(number, v.minValue(0.5), v.maxValue(60)) })), v.maxLength(40)),
});
export type BoxObject = Omit<v.InferOutput<typeof objectSchema>, "pose" | "keyframes" | "pathKind" | "splatQuality"> & {
  pose?: ActorPoseMap | undefined;
  keyframes?: BoxKeyframe[] | undefined;
  pathKind?: MotionPathKind | undefined;
  splatQuality?: SplatQuality | undefined;
};
export type Shot = v.InferOutput<typeof sceneSchema>["shots"][number];
export interface Scene {
  objects: BoxObject[];
  shots: Shot[];
}
export interface BoxProject extends Scene {
  id: string; name: string; ratio: Ratio; updatedAt: number; thumbnail?: Blob | undefined;
  task?: { id: string; prompt: string; duration?: number | undefined } | undefined;
  error?: string | undefined;
  history?: { prompt: string; result: string }[] | undefined;
}
export const objectLabels: Record<Kind, string> = { sphere: "球体", box: "立方体", pyramid: "棱锥", cylinder: "圆柱体", torus: "环形", cone: "圆锥", actor: "角色",
  sun: "自然光", point: "点光源", spot: "聚光灯", camera: "机位", glb: "导入 GLB", splat: "高斯泼溅" };
export function makeObject(kind: Kind, title = objectLabels[kind]): BoxObject {
  const position: Vec = kind === "camera" ? [9, 5, 10] : kind === "sun" || kind === "spot" ? [4, 7, 3] : kind === "point" ? [1, 3, 1] : [0, 0.5, 0];
  return { id: crypto.randomUUID(), name: title, kind, position, rotation: [0, 0, 0], scale: [1, 1, 1], color: "#e8e9ed",
    ...(kind === "camera" || kind === "spot" ? { target: [0, 0.8, 0] as Vec } : {}) };
}

export function makeProject(ratio: Ratio, seconds = 15): BoxProject {
  const camera = makeObject("camera", "机位 1");
  return { id: crypto.randomUUID(), name: "未命名 3D-BOX", ratio, updatedAt: Date.now(), objects: [camera],
    shots: [{ id: crypto.randomUUID(), name: camera.name, cameraId: camera.id, seconds }] };
}

let database: Promise<IDBDatabase> | undefined;
function db() {
  return database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("infinite-canvas-3d-box", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("projects", { keyPath: "id" });
      request.result.createObjectStore("models");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => { database = undefined; reject(request.error); };
  });
}

async function read<T>(store: string, operation: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const request = operation(database.transaction(store, "readonly").objectStore(store));
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function write(storeNames: string[], operation: (tx: IDBTransaction) => void) {
  const database = await db();
  await new Promise<void>((resolve, reject) => {
    const tx = database.transaction(storeNames, "readwrite");
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error("无法保存 3D-BOX"));
    operation(tx);
  });
}
export const listProjects = () => read<BoxProject[]>("projects", (s) => s.getAll());
export const saveProject = (p: BoxProject) => write(["projects"], (tx) => { tx.objectStore("projects").put(p); });
export const storeBoxArchive = (p: BoxProject, models: ReadonlyMap<string, Blob>) => write(["projects", "models"], tx => {
  tx.objectStore("projects").put(p);
  for (const [key, blob] of models) tx.objectStore("models").put(blob, key);
});
export const readModel = (key: string) => read<Blob | undefined>("models", (s) => s.get(key));
export const deleteProject = (p: BoxProject) => write(["projects", "models"], (tx) => {
  tx.objectStore("projects").delete(p.id);
  // Imported files are private to the project; clones copy the underlying blobs.
  const cursor = tx.objectStore("models").openKeyCursor(IDBKeyRange.bound(`${p.id}/`, `${p.id}/\uffff`));
  cursor.onsuccess = () => { const c = cursor.result; if (c) { tx.objectStore("models").delete(c.primaryKey); c.continue(); } };
});
export async function saveModel(projectId: string, file: File): Promise<string> {
  const header = new DataView(await file.slice(0, 12).arrayBuffer());
  if (header.byteLength < 12 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2 || header.getUint32(8, true) !== file.size) {
    throw new Error("请选择有效的 GLB 2.0 文件");
  }
  const key = `${projectId}/${crypto.randomUUID()}`;
  await write(["models"], (tx) => { tx.objectStore("models").put(file, key); });
  return key;
}
export async function saveSplatFile(projectId: string, file: File): Promise<string> {
  const lower = file.name.toLowerCase();
  if (!lower.endsWith(".splat") && !lower.endsWith(".ply")) {
    throw new Error("请选择 .splat 或 .ply 格式的 3D 高斯泼溅文件");
  }
  const key = `${projectId}/${crypto.randomUUID()}`;
  await write(["models"], (tx) => { tx.objectStore("models").put(file, key); });
  return key;
}
export async function duplicateProject(source: BoxProject): Promise<BoxProject> {
  const id = crypto.randomUUID();
  const assets = new Map<string, Blob>();
  const objects = await Promise.all(source.objects.map(async (item) => {
    if (!item.blobKey) return item;
    const asset = await readModel(item.blobKey);
    if (!asset) throw new Error(`找不到模型：${item.name}`);
    const blobKey = `${id}/${item.id}`;
    assets.set(blobKey, asset);
    return { ...item, blobKey };
  }));
  const project = { ...source, id, objects, name: `${source.name} 副本`, updatedAt: Date.now(), task: undefined, error: undefined };
  await write(["projects", "models"], (tx) => {
    tx.objectStore("projects").put(project);
    for (const [key, blob] of assets) tx.objectStore("models").put(blob, key);
  });
  return project;
}

export async function loadBoxModels() {
  const catalog = await loadProviderCatalog();
  return catalog.flatMap(({ provider, models }) => provider.enabled ? models.filter(isTextGenerationModel).map((m) => ({
    value: JSON.stringify([provider.id, m.definitionId]), label: m.displayName, description: provider.displayName,
    providerId: provider.id, modelId: m.definitionId,
  })) : []);
}
export type BoxModel = Awaited<ReturnType<typeof loadBoxModels>>[number];

export function startBoxTask(project: BoxProject, model: BoxModel, prompt: string, duration: number | null,
  refs: readonly PromptReferenceInput[], selectedId: string | null) {
  const shape = '{"objects":[{"id":"cam1","name":"机位1","kind":"camera","position":[8,4,10],"rotation":[0,0,0],"scale":[1,1,1],"color":"#eeeeee","target":[0,1,0],"fov":40,"path":[[8,4,10],[4,3,8]]}],"shots":[{"id":"shot1","name":"开场","cameraId":"cam1","seconds":5}]}';
  return textGenerationClient.start({ canvasId: project.id, sourceNodeId: "3d-box", providerConnectionId: model.providerId,
    modelDefinitionId: model.modelId, referenceInputs: refs, userPrompt: [
      "你是影视三维预演导演。输出完整场景 JSON，禁止 Markdown、代码、URL 和解释文字。场景用几何体、角色、灯、机位和镜头表达；不要用文字代替空间调度。",
      `约定：右手坐标，Y 向上，地面 y=0，rotation 单位为弧度，scale 三轴均大于零，可用类型 ${kinds.filter(k => k !== "glb").join(", ")}。用 position 设置站位，用 path 的三维点表达镜头或角色运动。`,
      "actor 可选 motion: idle、walk、run、gesture、turn。camera 可用 aimPath（按镜头时间采样的三维注视点）实现变焦时的跟拍和摇摄，固定目标用 target。",
      "机位可用 target、fov，每个镜头引用有效机位。所有对象及镜头 ID 必须唯一。保留未要求改动的对象及其 ID，导入的 GLB 必须保持原 id 和 kind。",
      `结构：${shape}`, `画幅：${project.ratio}；成片时长：${duration === null ? "自动决定" : `${duration} 秒`}；当前选中对象：${selectedId ?? "无"}。`,
      `已有场景：${JSON.stringify({ objects: project.objects.map(({ blobKey: _key, ...o }) => o), shots: project.shots })}`,
      `导演要求：${prompt}`,
    ].join("\n") });
}

export async function readBoxTask(project: BoxProject): Promise<BoxProject | null> {
  if (!project.task) return null;
  const { id, prompt, duration } = project.task;
  const status = await generationClient.getProgress(id);
  const failure = (error: string) => ({ ...project, error, task: undefined, updatedAt: Date.now() });
  if (status.summary.status === "succeeded") {
    const raw = (status.textOutput ?? (await generationClient.get(id)).textOutput)?.optimizedPrompt;
    if (!raw) return failure("模型没有返回场景数据");
    const json = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    let value: unknown;
    try { value = JSON.parse(json); } catch { return failure("模型没有返回有效的 3D 场景 JSON，请调整描述后重新生成"); }
    const parsed = v.safeParse(sceneSchema, value);
    if (!parsed.success) return failure("模型返回的场景结构无法读取，请调整描述后重新生成");
    const { objects, shots } = parsed.output;
    const byId = new Map(objects.map((item) => [item.id, item]));
    if (byId.size !== objects.length || new Set(shots.map(s => s.id)).size !== shots.length || !shots.length ||
        shots.some((shot) => byId.get(shot.cameraId)?.kind !== "camera") || objects.some(o => o.scale.some(n => n <= 0))) {
      return failure("模型返回了重复对象、无效机位或不可用的物体缩放");
    }
    const originals = new Map(project.objects.filter(o => o.kind === "glb" || o.kind === "splat").map(o => [o.id, o]));
    if (objects.some(o => (o.kind === "glb" || o.kind === "splat") && !originals.get(o.id)?.blobKey)) return failure("模型引用了不存在的 3D 资产");
    if (duration !== undefined && shots.length * 0.5 > duration) return failure("生成的镜头太多，无法放进指定时长");
    const fitted = duration === undefined ? shots : shots.map(shot => ({ ...shot,
      seconds: 0.5 + (duration - shots.length * 0.5) * shot.seconds / totalSeconds(shots),
    }));
    return { ...project, objects: objects.map((o) => {
      if (o.kind !== "glb" && o.kind !== "splat") return { ...o, blobKey: undefined } as BoxObject;
      const original = originals.get(o.id);
      return { ...o, blobKey: original?.blobKey, parts: original?.parts, splatFileName: original?.splatFileName } as BoxObject;
    }), shots: fitted, task: undefined, error: undefined, updatedAt: Date.now(),
      history: [...(project.history ?? []), { prompt, result: `${objects.length} 个场景元素 · ${shots.length} 个镜头` }].slice(-30) };
  }
  if (["failed", "unknown", "interrupted", "cancelled"].includes(status.summary.status)) {
    return failure(backendErrorMessage(status.finalError ?? new Error(`生成任务未完成（${status.summary.status}）`)));
  }
  return null;
}

export const totalSeconds = (shots: Shot[]) => shots.reduce((n, shot) => n + shot.seconds, 0);
export const aspect = (ratio: Ratio) => { const [width = 16, height = 9] = ratio.split(":").map(Number); return width / height; };
export function shotAt(shots: Shot[], time: number) {
  let start = 0;
  for (const shot of shots) {
    if (time < start + shot.seconds || shot === shots.at(-1)) {
      return { shot, progress: Math.min(1, Math.max(0, (time - start) / shot.seconds)) };
    }
    start += shot.seconds;
  }
  return null;
}
