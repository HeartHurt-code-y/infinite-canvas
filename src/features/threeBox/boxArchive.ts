import * as v from "valibot";
import { isDesktopRuntime } from "../../lib/backend";
import { ratios, readModel, sceneSchema, storeBoxArchive, type BoxProject } from "./boxProject";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const magic = "3DBOX/1\n";
const assetSchema = v.object({ key: v.string(), bytes: v.pipe(v.number(), v.integer(), v.minValue(12), v.maxValue(1_073_741_824)) });
const manifestSchema = v.intersect([sceneSchema, v.object({ name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(150)),
  ratio: v.picklist(ratios), assets: v.pipe(v.array(assetSchema), v.maxLength(250)) })]);

export async function archiveBox(p: BoxProject) {
  const keys = [...new Set(p.objects.flatMap(o => o.blobKey ? [o.blobKey] : []))];
  const files = await Promise.all(keys.map(async key => {
    const blob = await readModel(key); if (!blob) throw new Error("缺少 GLB 原文件，无法打包项目"); return { key, blob };
  }));
  const header = encoder.encode(JSON.stringify({ name: p.name, ratio: p.ratio, objects: p.objects, shots: p.shots,
    assets: files.map(({ key, blob }) => ({ key, bytes: blob.size })) }));
  const length = new Uint8Array(4); new DataView(length.buffer).setUint32(0, header.byteLength, true);
  return new Blob([encoder.encode(magic), length, header, ...files.map(file => file.blob)], { type: "application/octet-stream" });
}

export async function importBoxArchive(file: Blob): Promise<BoxProject> {
  const prefix = await file.slice(0, 12).arrayBuffer();
  if (prefix.byteLength !== 12 || decoder.decode(prefix.slice(0, 8)) !== magic) throw new Error("不是可读取的 3D-BOX 项目文件");
  const length = new DataView(prefix).getUint32(8, true);
  if (length > 4 * 1024 * 1024 || length + 12 > file.size) throw new Error("3D-BOX 项目文件头无效");
  const scene = v.parse(manifestSchema, JSON.parse(await file.slice(12, 12 + length).text()));
  const id = crypto.randomUUID();
  const models = new Map<string, Blob>();
  const keyLookup = new Map<string, string>();
  let position = 12 + length;
  for (const asset of scene.assets) {
    if (keyLookup.has(asset.key) || position + asset.bytes > file.size) throw new Error("3D-BOX 的模型索引已损坏");
    const bytes = file.slice(position, position + asset.bytes, "model/gltf-binary");
    const head = new DataView(await bytes.slice(0, 12).arrayBuffer());
    if (head.getUint32(0, true) !== 0x46546c67 || head.getUint32(4, true) !== 2 || head.getUint32(8, true) !== bytes.size) throw new Error("3D-BOX 含有无效的 GLB 模型");
    position += asset.bytes;
    const key = `${id}/${crypto.randomUUID()}`;
    keyLookup.set(asset.key, key); models.set(key, bytes);
  }
  const objects = scene.objects.map(o => {
    if (o.kind !== "glb") return { ...o, blobKey: undefined };
    const key = o.blobKey && keyLookup.get(o.blobKey);
    if (!key) throw new Error("3D-BOX 缺少场景需要的模型");
    return { ...o, blobKey: key };
  });
  if (position !== file.size || new Set(objects.map(o => o.id)).size !== objects.length || new Set(scene.shots.map(s => s.id)).size !== scene.shots.length ||
      scene.shots.some(s => !objects.some(o => o.id === s.cameraId && o.kind === "camera"))) throw new Error("3D-BOX 项目结构不完整");
  const p = { id, name: scene.name, ratio: scene.ratio, objects, shots: scene.shots, updatedAt: Date.now() };
  await storeBoxArchive(p, models); return p;
}

export async function saveBoxArchive(project: BoxProject) {
  const name = `${project.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").slice(0, 100)}.3dbox`;
  if (isDesktopRuntime()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: name, filters: [{ name: "3D-BOX 项目", extensions: ["3dbox"] }] });
    if (!path) return;
    const [{ writeFile }, blob] = await Promise.all([import("@tauri-apps/plugin-fs"), archiveBox(project)]);
    await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
  } else {
    const src = URL.createObjectURL(await archiveBox(project));
    const link = document.createElement("a"); link.href = src; link.download = name; link.click();
    window.setTimeout(() => URL.revokeObjectURL(src), 5_000);
  }
}

export async function pickBoxFile(extension: "3dbox" | "glb", title: string) {
  const [{ open }, { readFile }] = await Promise.all([import("@tauri-apps/plugin-dialog"), import("@tauri-apps/plugin-fs")]);
  const path = await open({ title, filters: [{ name: extension === "3dbox" ? "3D-BOX 项目" : "GLB 模型", extensions: [extension] }] });
  if (typeof path !== "string") return null;
  const bytes = await readFile(path);
  return new File([Uint8Array.from(bytes)], path.split(/[\\/]/).at(-1) ?? `项目.${extension}`);
}
