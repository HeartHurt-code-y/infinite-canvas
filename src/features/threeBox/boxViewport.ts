import * as T from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { TransformControls } from "three/addons/controls/TransformControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { aspect, readModel, shotAt, totalSeconds, type AssetPart, type BoxObject, type BoxProject, type Vec } from "./boxProject";
import { applyActorPoseToRig, buildArticulatedActor, type ArticulatedActorRig } from "./boxRigging";
import { evaluateKeyframes, smoothMotionPath } from "./boxAnimation";
import { buildGaussianSplatMesh, parseGaussianSplatBuffer } from "./boxGaussianSplat";

const vector = (v: Vec) => new T.Vector3(...v);
const geometry = new Set<T.BufferGeometry>();
const remember = <G extends T.BufferGeometry>(g: G) => { geometry.add(g); return g; };
const cube = remember(new T.BoxGeometry(1, 1, 1));
const sphere = remember(new T.SphereGeometry(0.55, 24, 16));
const pyramid = remember(new T.ConeGeometry(0.78, 1.2, 4));
const cylinder = remember(new T.CylinderGeometry(0.48, 0.48, 1.2, 24));
const torus = remember(new T.TorusGeometry(0.45, 0.16, 16, 32));
const cone = remember(new T.ConeGeometry(0.55, 1.2, 24));
const cameraShape = remember(new T.ConeGeometry(0.42, 0.48, 4));
const markerSphere = remember(new T.SphereGeometry(0.18, 12, 8));

function clearObject(object: T.Object3D) {
  object.traverse((child) => {
    if (!(child instanceof T.Mesh || child instanceof T.Line || child instanceof T.Points)) return;
    if (!geometry.has(child.geometry)) child.geometry.dispose();
    for (const material of Array.isArray(child.material) ? child.material : [child.material]) {
      for (const value of Object.values(material)) if (value instanceof T.Texture) value.dispose();
      material.dispose();
    }
  });
}
function mesh(geometry: T.BufferGeometry, color: string, basic = false) {
  return new T.Mesh(geometry, basic ? new T.MeshBasicMaterial({ color }) : new T.MeshStandardMaterial({ color, roughness: 0.78 }));
}
function curve(points: Vec[]) {
  return points.length === 2 ? new T.LineCurve3(vector(points[0]!), vector(points[1]!)) :
    new T.CatmullRomCurve3(points.map(vector));
}

interface ViewOptions { project: BoxProject; time: number; selected: string | null; preview: boolean;
  tool: "translate" | "rotate" | "scale" | "path" | "orbit"; }
interface Callbacks { select: (id: string | null) => void; transform: (id: string, patch: Partial<BoxObject>) => void;
  path: (id: string, points: Vec[]) => void; error: (error: unknown) => void;
  parts: (id: string, parts: AssetPart[]) => void }

interface ViewEntry {
  group: T.Group;
  signature: string;
  path?: T.Line;
  track?: T.Curve<T.Vector3>;
  marker?: T.Object3D;
  parts?: Map<string, { node: T.Object3D; visible: boolean }>;
  mixer?: T.AnimationMixer;
  aim?: T.Curve<T.Vector3>;
  actor?: ArticulatedActorRig;
}

export class BoxViewport {
  readonly renderer: T.WebGLRenderer;
  readonly scene = new T.Scene();
  readonly objects = new T.Group();
  readonly helpers = new T.Group();
  readonly grid = new T.GridHelper(160, 160, 0x505864, 0x626b76);
  readonly axes = new T.LineSegments(
    new T.BufferGeometry().setFromPoints([new T.Vector3(-80, 0, 0), new T.Vector3(80, 0, 0),
      new T.Vector3(0, 0, -80), new T.Vector3(0, 0, 80)]).setAttribute("color", new T.Float32BufferAttribute(
      [0.62, 0.24, 0.27, 0.62, 0.24, 0.27, 0.23, 0.37, 0.64, 0.23, 0.37, 0.64], 3)),
    new T.LineBasicMaterial({ vertexColors: true }),
  );
  readonly orbitCamera = new T.PerspectiveCamera(42, 1, 0.05, 500);
  readonly filmCamera = new T.PerspectiveCamera(42, 1, 0.05, 500);
  readonly orbit: OrbitControls;
  readonly transform: TransformControls;
  readonly entries = new Map<string, ViewEntry>();
  readonly ray = new T.Raycaster();
  readonly ground = new T.Plane(new T.Vector3(0, 1, 0));
  readonly size = new ResizeObserver(() => this.draw());
  readonly view: HTMLCanvasElement;
  #options?: ViewOptions;
  #start: [number, number] | null = null;
  #path: Vec[] | null = null;
  #ink: T.Line | null = null;
  #frame = 0;
  #disposed = false;
  #transforming = false;
  #transformOrigin: T.Vector3 | null = null;
  #exporting = false;

  constructor(readonly host: HTMLElement, readonly callbacks: Callbacks, readonly monitor: HTMLCanvasElement) {
    this.renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.view = this.renderer.domElement;
    this.view.setAttribute("aria-label", "3D 场景视口");
    host.append(this.view);
    this.scene.background = new T.Color("#838790");
    this.scene.fog = new T.Fog("#838790", 23, 84);
    this.scene.add(this.objects, this.helpers, new T.HemisphereLight(0xffffff, 0xa7a5a0, 2.35));
    this.grid.position.y = -0.002;
    this.axes.position.y = 0.005;
    this.helpers.add(this.grid, this.axes);
    this.orbitCamera.position.set(14, 10, 17);
    this.orbit = new OrbitControls(this.orbitCamera, this.view);
    this.orbit.target.set(0, 0.5, 0);
    this.orbit.update();
    this.orbit.addEventListener("change", this.draw);
    this.transform = new TransformControls(this.orbitCamera, this.view);
    this.transform.setSize(0.72);
    this.helpers.add(this.transform.getHelper());
    this.transform.addEventListener("change", this.draw);
    this.transform.addEventListener("dragging-changed", this.dragging);
    this.view.addEventListener("pointerdown", this.down);
    this.view.addEventListener("pointermove", this.move);
    this.view.addEventListener("pointerup", this.up);
    this.view.addEventListener("pointercancel", this.cancel);
    this.size.observe(host);
  }

  update(options: ViewOptions) {
    const old = this.#options;
    this.#options = options;
    if (old?.project.objects !== options.project.objects) this.sync(options.project.objects);
    const attached = options.selected ? this.entries.get(options.selected)?.group : undefined;
    const transformMode = options.tool === "translate" || options.tool === "rotate" || options.tool === "scale";
    if (attached && !options.preview && transformMode) {
      this.transform.setMode(options.tool as "translate" | "rotate" | "scale");
      if (this.transform.object !== attached) this.transform.attach(attached);
    } else if (this.transform.object) this.transform.detach();
    this.orbit.enabled = !options.preview && options.tool !== "path" && !this.#transforming;
    this.draw();
  }
  sync(items: BoxObject[]) {
    const ids = new Set(items.map(o => o.id));
    const remove = (id: string, entry: ViewEntry) => {
      if (this.transform.object === entry.group) this.transform.detach();
      entry.mixer?.stopAllAction();
      entry.group.removeFromParent(); clearObject(entry.group);
      entry.marker?.removeFromParent(); if (entry.marker) clearObject(entry.marker);
      entry.path?.removeFromParent(); if (entry.path) clearObject(entry.path);
      this.entries.delete(id);
    };
    for (const [id, entry] of this.entries) if (!ids.has(id)) remove(id, entry);
    for (const item of items) {
      const signature = JSON.stringify([item.kind, item.color, item.blobKey, item.path, item.target, item.aimPath, item.splatQuality, item.splatShowCollision]);
      let entry = this.entries.get(item.id);
      if (entry && entry.signature !== signature) { remove(item.id, entry); entry = undefined; }
      if (!entry) {
        const group = new T.Group(); group.userData["id"] = item.id;
        entry = { group, signature }; this.entries.set(item.id, entry); this.objects.add(group);
        if (
          item.kind === "box" ||
          item.kind === "sphere" ||
          item.kind === "pyramid" ||
          item.kind === "cylinder" ||
          item.kind === "torus" ||
          item.kind === "cone"
        ) {
          const geo =
            item.kind === "box"
              ? cube
              : item.kind === "sphere"
                ? sphere
                : item.kind === "pyramid"
                  ? pyramid
                  : item.kind === "cylinder"
                    ? cylinder
                    : item.kind === "torus"
                      ? torus
                      : cone;
          group.add(mesh(geo, item.color));
        } else if (item.kind === "actor") {
          const rig = buildArticulatedActor(item.color);
          group.add(rig.root);
          entry.actor = rig;
        } else if (item.kind === "splat" && item.blobKey) {
          const key = item.blobKey;
          const quality = item.splatQuality ?? "standard";
          const showCollision = item.splatShowCollision === true;
          const fileName = item.splatFileName ?? `${item.name}.splat`;
          void readModel(key).then(async data => {
            if (!data) throw new Error(`找不到高斯泼溅资产：${item.name}`);
            const cloud = parseGaussianSplatBuffer(await data.arrayBuffer(), fileName, quality);
            if (this.entries.get(item.id)?.group !== group || this.#disposed) return;
            const splatGroup = buildGaussianSplatMesh(cloud, quality, showCollision);
            group.add(splatGroup);
            this.draw();
          }).catch(error => { if (!this.#disposed && this.entries.get(item.id)?.group === group) this.callbacks.error(error); });
        } else if (item.kind === "glb" && item.blobKey) {
          const key = item.blobKey;
          void readModel(key).then(async data => {
            if (!data) throw new Error(`找不到模型：${item.name}`);
            const manager = new T.LoadingManager().setURLModifier(url => {
              if (url.startsWith("blob:") || url.startsWith("data:")) return url;
              throw new Error("GLB 必须内嵌纹理和网格，无法加载外部资源");
            });
            const asset = await new GLTFLoader(manager).parseAsync(await data.arrayBuffer(), "");
            if (this.entries.get(item.id)?.group !== group || this.#disposed) { clearObject(asset.scene); return; }
            const current = this.entries.get(item.id);
            if (!current) { clearObject(asset.scene); return; }
            group.add(asset.scene);
            if (asset.animations[0]) {
              current.mixer = new T.AnimationMixer(asset.scene);
              current.mixer.clipAction(asset.animations[0]).play();
            }
            const parts = new Map<string, { node: T.Object3D; visible: boolean }>();
            const tree: AssetPart[] = [];
            function collect(parent: T.Object3D, base: string | null, depth: number) {
              if (depth > 32) return;
              for (const [index, node] of parent.children.entries()) {
                if (parts.size >= 5000) break;
                const path = base === null ? String(index) : `${base}/${index}`;
                parts.set(path, { node, visible: node.visible });
                tree.push({ path, parent: base, label: node.name || (node instanceof T.Mesh ? `网格 ${index + 1}` : `物体 ${index + 1}`) });
                collect(node, path, depth + 1);
              }
            }
            collect(asset.scene, null, 0);
            current.parts = parts;
            this.applyParts(current, this.#options?.project.objects.find(object => object.id === item.id));
            this.callbacks.parts(item.id, tree);
            this.draw();
          }).catch(error => { if (!this.#disposed && this.entries.get(item.id)?.group === group) this.callbacks.error(error); });
        } else {
          if (item.kind === "sun") group.add(new T.DirectionalLight(item.color, 2));
          if (item.kind === "point") group.add(new T.PointLight(item.color, 28, 45, 2));
          if (item.kind === "spot") {
            const light = new T.SpotLight(item.color, 85, 45, Math.PI / 5, 0.45);
            this.objects.updateMatrixWorld();
            light.target.position.copy(vector(item.target ?? [0, 0, 0]).sub(vector(item.position)));
            group.add(light, light.target);
          }
          const marker = mesh(item.kind === "camera" ? cameraShape : markerSphere, item.kind === "camera" ? "#62baff" : "#ffcc69", true);
          // Marker belongs to helpers so it can't appear in the film or the GLB.
          marker.userData["id"] = item.id; this.helpers.add(marker); entry.marker = marker;
        }
        if (item.path && item.path.length > 1) {
          entry.track = curve(item.path);
          entry.path = new T.Line(new T.BufferGeometry().setFromPoints(entry.track.getPoints(100)),
            new T.LineBasicMaterial({ color: item.kind === "camera" ? 0x5ad9ff : 0xffcc70 }));
          this.helpers.add(entry.path);
        }
        if (item.aimPath && item.aimPath.length > 1) entry.aim = curve(item.aimPath);
      }
      entry.group.name = item.name;
      entry.group.position.fromArray(item.position);
      entry.group.rotation.set(...item.rotation);
      entry.group.scale.fromArray(item.scale);
      entry.group.visible = !item.hidden;
      this.applyParts(entry, item);
      if (entry.path) entry.path.visible = !item.hidden;
    }
  }

  applyParts(entry: ViewEntry, item?: BoxObject) {
    if (!entry.parts) return;
    const edits = new Map(item?.parts?.map(edit => [edit.path, edit]));
    for (const [path, { node, visible }] of entry.parts) {
      const edit = edits.get(path);
      node.visible = visible && !edit?.hidden && !edit?.removed;
    }
  }

  focus(id: string, part?: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    const target = part ? entry.parts?.get(part)?.node : entry.group;
    if (!target) return;
    const bounds = new T.Box3().setFromObject(target);
    const center = bounds.isEmpty() ? target.getWorldPosition(new T.Vector3()) : bounds.getCenter(new T.Vector3());
    const radius = bounds.isEmpty() ? 1 : bounds.getBoundingSphere(new T.Sphere()).radius;
    const direction = this.orbitCamera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(center);
    this.orbitCamera.position.copy(center).addScaledVector(direction, Math.max(1.6, radius * 3.1));
    this.orbit.update();
    this.draw();
  }

  #point(x: number, y: number) {
    const rect = this.view.getBoundingClientRect();
    this.ray.setFromCamera(new T.Vector2(((x - rect.x) / rect.width) * 2 - 1, 1 - ((y - rect.y) / rect.height) * 2), this.orbitCamera);
  }
  #addInk(event: PointerEvent) {
    const path = this.#path;
    if (!path || path.length >= 240) return;
    this.#point(event.clientX, event.clientY);
    const p = this.ray.ray.intersectPlane(this.ground, new T.Vector3());
    const active = this.#options?.project.objects.find(o => o.id === this.#options?.selected);
    if (!p || !active || Math.abs(p.x) > 150 || Math.abs(p.z) > 150) return;
    p.y = active.position[1];
    const last = path.at(-1);
    if (last && p.distanceTo(vector(last)) < 0.25) return;
    path.push(p.toArray());
    if (this.#ink) { this.#ink.geometry.dispose(); this.#ink.geometry = new T.BufferGeometry().setFromPoints(path.map(vector)); }
    this.draw();
  }
  down = (e: PointerEvent) => {
    if (e.button !== 0 || this.#options?.preview || this.#transforming || this.transform.axis) return;
    this.#start = [e.clientX, e.clientY];
    if (this.#options?.tool === "path" && this.#options.selected) {
      this.#path = []; this.#ink = new T.Line(new T.BufferGeometry(), new T.LineBasicMaterial({ color: 0x57e1ff }));
      this.helpers.add(this.#ink); this.view.setPointerCapture(e.pointerId); this.#addInk(e);
    }
  };
  move = (e: PointerEvent) => this.#addInk(e);
  up = (e: PointerEvent) => {
    const start = this.#start;
    if (!start) return;
    if (this.#path) {
      this.#addInk(e);
      const id = this.#options?.selected;
      const selectedObj = this.#options?.project.objects.find(o => o.id === id);
      if (id && this.#path.length > 1) {
        const finalPoints = selectedObj?.pathKind === "pencil" ? smoothMotionPath(this.#path, 2) : this.#path;
        this.callbacks.path(id, finalPoints);
      }
    } else if (!this.#transforming && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 5) {
      this.#point(e.clientX, e.clientY);
      const hit = this.ray.intersectObjects([...this.entries.values()].flatMap(entry => entry.group.visible ?
        [entry.group, ...(entry.marker ? [entry.marker] : [])] : []), true).find(({ object }) => {
        for (let node: T.Object3D | null = object; node; node = node.parent) if (!node.visible) return false;
        return true;
      });
      let object = hit?.object;
      while (object && !object.userData["id"]) object = object.parent ?? undefined;
      this.callbacks.select(object?.userData["id"] as string | undefined ?? null);
    }
    this.cancel();
  };
  cancel = () => {
    this.#start = null; this.#path = null;
    if (this.#ink) { this.#ink.removeFromParent(); clearObject(this.#ink); this.#ink = null; this.draw(); }
  };
  dragging = (event: { value: unknown }) => {
    this.#transforming = Boolean(event.value);
    this.orbit.enabled = !this.#transforming;
    const o = this.transform.object;
    if (!o) return;
    if (this.#transforming) { this.#transformOrigin = o.position.clone(); return; }
    const id = o.userData["id"] as string;
    const item = this.#options?.project.objects.find(object => object.id === id);
    const delta = this.#transformOrigin ? o.position.clone().sub(this.#transformOrigin) : new T.Vector3();
    this.#transformOrigin = null;
    const patch: Partial<BoxObject> = { rotation: [o.rotation.x, o.rotation.y, o.rotation.z], scale: o.scale.toArray() };
    if (delta.lengthSq() > 0 && item) {
      patch.position = vector(item.position).add(delta).toArray();
      if (item.path?.length) patch.path = item.path.map(point => vector(point).add(delta).toArray());
    }
    this.callbacks.transform(id, patch);
  };

  pose(time: number) {
    const project = this.#options?.project;
    if (!project) return;
    const current = shotAt(project.shots, time);
    const camera = project.objects.find(o => o.id === current?.shot.cameraId);
    let activeCameraKf: ReturnType<typeof evaluateKeyframes> = null;
    for (const o of project.objects) {
      const entry = this.entries.get(o.id);
      if (!entry) continue;
      entry.mixer?.setTime(time);
      const kf = evaluateKeyframes(o.keyframes, time);
      if (o === camera) activeCameraKf = kf;
      const t = o.kind === "camera" ? o === camera ? current?.progress ?? 0 : 0 : Math.min(1, time / Math.max(0.1, totalSeconds(project.shots)));
      const point = kf?.position ? vector(kf.position) : (entry.track?.getPointAt(t) ?? vector(o.position));
      if (!this.#transforming || this.transform.object !== entry.group) {
        entry.group.position.copy(point);
        if (kf?.rotation) entry.group.rotation.set(...kf.rotation);
        else if (entry.track && o.orientAlongPath !== false && o.kind !== "actor" && o.kind !== "camera") {
          const tan = entry.track.getTangentAt(t);
          if (Math.abs(tan.x) + Math.abs(tan.z) > 0.0001) entry.group.rotation.y = Math.atan2(tan.x, tan.z);
        }
        if (kf?.scale) entry.group.scale.fromArray(kf.scale);
      }
      if (entry.actor) this.poseActor(entry, o, time, t, kf?.pose);
      if (entry.marker) { entry.marker.position.copy(entry.group.position); entry.marker.visible = !o.hidden; }
    }
    const position = camera && this.entries.get(camera.id)?.group.position;
    this.filmCamera.position.copy(position ?? new T.Vector3(9, 5, 10));
    const aim = activeCameraKf?.target
      ? vector(activeCameraKf.target)
      : (camera && this.entries.get(camera.id)?.aim?.getPoint(current?.progress ?? 0));
    this.filmCamera.lookAt(aim || vector(camera?.target ?? [0, 0.8, 0]));
    if (camera) {
      const [x, y, z] = activeCameraKf?.rotation ?? camera.rotation;
      this.filmCamera.rotateX(x); this.filmCamera.rotateY(y); this.filmCamera.rotateZ(z);
    }
    this.filmCamera.fov = activeCameraKf?.fov ?? camera?.fov ?? 42;
    this.filmCamera.aspect = aspect(project.ratio);
    this.filmCamera.updateProjectionMatrix();
  }
  poseActor(entry: ViewEntry, object: BoxObject, time: number, progress: number, kfPose?: BoxObject["pose"]) {
    if (!entry.actor) return;
    const { root, limbs } = entry.actor;
    applyActorPoseToRig(entry.actor, kfPose ?? object.pose);
    root.position.y = 0;
    root.rotation.y = 0;
    if (entry.track && object.orientAlongPath !== false) {
      const t = entry.track.getTangentAt(progress);
      if (Math.abs(t.x) + Math.abs(t.z) > 0.0001) root.rotation.y = Math.atan2(t.x, t.z);
    }
    const motion = object.motion ?? (entry.track ? "walk" : "idle");
    if (motion === "walk" || motion === "run") {
      const running = motion === "run";
      const phase = time * (running ? 13 : 7.5);
      const swing = Math.sin(phase) * (running ? 0.9 : 0.47);
      root.position.y = Math.abs(Math.sin(phase)) * (running ? 0.09 : 0.03);
      limbs.forEach((joint, i) => { joint.rotation.x += i % 2 === 0 ? swing : -swing; });
    } else if (motion === "gesture" && limbs[3]) {
      limbs[3].rotation.z = -2.22 + Math.sin(time * 5) * 0.28;
    } else if (motion === "turn") {
      root.rotation.y += progress * Math.PI * 2;
    }
  }
  draw = () => {
    if (this.#exporting || this.#disposed) return;
    cancelAnimationFrame(this.#frame);
    this.#frame = requestAnimationFrame(() => {
      const { width, height } = this.host.getBoundingClientRect();
      const options = this.#options;
      if (!width || !height || !options) return;
      if (this.view.style.width !== `${width}px` || this.view.style.height !== `${height}px`) this.renderer.setSize(width, height);
      this.pose(options.time);
      this.orbitCamera.aspect = width / height; this.orbitCamera.updateProjectionMatrix();
      this.helpers.visible = false;
      const { x, y, w, h } = this.renderFilm(this.renderer, width, height);
      const monitor = this.monitor.getContext("2d");
      if (monitor) monitor.drawImage(this.view, x * this.renderer.getPixelRatio(), (height - y - h) * this.renderer.getPixelRatio(),
        w * this.renderer.getPixelRatio(), h * this.renderer.getPixelRatio(), 0, 0, this.monitor.width, this.monitor.height);
      if (!options.preview) {
        this.helpers.visible = true;
        this.renderer.setViewport(0, 0, width, height);
        this.renderer.render(this.scene, this.orbitCamera);
      }
    });
  };
  renderFilm(renderer: T.WebGLRenderer, width: number, height: number) {
    const ratio = this.filmCamera.aspect;
    const w = Math.min(width, height * ratio), h = Math.min(height, width / ratio);
    const x = (width - w) / 2, y = (height - h) / 2;
    renderer.setClearColor(0x121212); renderer.clear();
    renderer.setViewport(x, y, w, h); renderer.setScissor(x, y, w, h); renderer.setScissorTest(true);
    renderer.render(this.scene, this.filmCamera); renderer.setScissorTest(false);
    return { x, y, w, h };
  }
  async image(film = true) {
    if (!film) return png(this.view);
    return this.withFilmRenderer(async (renderer, w, h) => { this.renderFilm(renderer, w, h); return png(renderer.domElement); });
  }
  async glb() {
    const result = await new GLTFExporter().parseAsync(this.objects, { binary: true, onlyVisible: true });
    return new Blob([result as ArrayBuffer], { type: "model/gltf-binary" });
  }
  async withFilmRenderer<TValue>(run: (renderer: T.WebGLRenderer, w: number, h: number) => Promise<TValue>) {
    if (this.#exporting) throw new Error("正在导出，请稍候");
    const ratio = this.#options ? aspect(this.#options.project.ratio) : 16 / 9;
    const w = Math.round(Math.min(1920, 1920 * ratio) / 2) * 2;
    const h = Math.round(w / ratio / 2) * 2;
    const renderer = new T.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.#exporting = true; this.helpers.visible = false;
    renderer.setSize(w, h);
    try { this.pose(this.#options?.time ?? 0); return await run(renderer, w, h); }
    finally { this.#exporting = false; renderer.dispose(); renderer.forceContextLoss(); this.draw(); }
  }
  async video(mimeType: string, seconds: number, progress: (p: number) => void, signal: AbortSignal) {
    return this.withFilmRenderer(async (renderer, w, h) => {
      this.pose(0); this.renderFilm(renderer, w, h);
      const stream = renderer.domElement.captureStream(30);
      try {
        const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 8_000_000 });
        const chunks: Blob[] = [];
        const captured = new Promise<Blob>((resolve, reject) => {
          recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
          recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType }));
          recorder.onerror = () => reject(new Error("视频录制失败"));
        });
        recorder.start();
        const begin = performance.now();
        const timer = window.setInterval(() => {
          const t = Math.min(seconds, (performance.now() - begin) / 1000);
          this.pose(t); this.renderFilm(renderer, w, h); progress(t / seconds);
          if ((signal.aborted || t >= seconds) && recorder.state === "recording") recorder.stop();
        }, 1000 / 30);
        try { const result = await captured; signal.throwIfAborted(); return result; }
        finally { window.clearInterval(timer); }
      } finally { stream.getTracks().forEach(track => track.stop()); }
    });
  }
  dispose() {
    this.#disposed = true; cancelAnimationFrame(this.#frame); this.size.disconnect();
    this.orbit.dispose(); this.transform.dispose();
    this.view.removeEventListener("pointerdown", this.down); this.view.removeEventListener("pointermove", this.move);
    this.view.removeEventListener("pointerup", this.up); this.view.removeEventListener("pointercancel", this.cancel);
    for (const entry of this.entries.values()) clearObject(entry.group);
    clearObject(this.helpers); this.entries.clear(); this.renderer.dispose(); this.renderer.forceContextLoss(); this.view.remove();
  }
}

function png(canvas: HTMLCanvasElement) { return new Promise<Blob>((resolve, reject) => canvas.toBlob(
  blob => { if (blob) resolve(blob); else reject(new Error("无法捕获视窗图像")); }, "image/png")); }

export const videoTypes = () => ["video/mp4;codecs=avc1.420034", "video/mp4", "video/webm;codecs=vp9", "video/webm"]
  .filter((type, index, types) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type) &&
    !types.slice(0, index).some(t => t.split(";")[0] === type.split(";")[0] && MediaRecorder.isTypeSupported(t)));
