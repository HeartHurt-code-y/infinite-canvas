import * as THREE from "three";

export interface PanoramaView { yaw: number; pitch: number; fov: number }
export const DEFAULT_PANORAMA_VIEW: PanoramaView = { yaw: 0, pitch: 0, fov: 75 };
export interface PanoramaViewport {
  view: (next: PanoramaView) => void;
  capture: (count: 1 | 4 | 12) => readonly { canvas: HTMLCanvasElement; yaw: number }[];
  dispose: () => void;
}

/** Render only after input or resize; idle canvas nodes never run an animation loop. */
export function createPanoramaViewport(host: HTMLElement, src: string, initial: PanoramaView,
  onReady: (width: number, height: number) => void, onError: (error: Error) => void): PanoramaViewport {
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.domElement.setAttribute("aria-hidden", "true");
  host.append(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(initial.fov, 16 / 9, .1, 10);
  const geometry = new THREE.SphereGeometry(5, 64, 40);
  geometry.scale(-1, 1, 1);
  const material = new THREE.MeshBasicMaterial();
  scene.add(new THREE.Mesh(geometry, material));
  let view = { ...initial };
  let disposed = false;
  let ready = false;
  let texture: THREE.Texture | null = null;
  const render = () => {
    const phi = THREE.MathUtils.degToRad(90 - view.pitch);
    const theta = THREE.MathUtils.degToRad(view.yaw + 180);
    camera.fov = view.fov;
    camera.lookAt(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta));
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  };
  const resize = () => {
    // offset sizes exclude the React Flow zoom transform.
    const width = Math.max(1, host.clientWidth), height = Math.max(1, host.clientHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    render();
  };
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  const contextLost = (event: Event) => { event.preventDefault(); onError(new Error("全景渲染已中断，请重新载入。")); };
  renderer.domElement.addEventListener("webglcontextlost", contextLost);
  new THREE.TextureLoader().load(src, loaded => {
    if (disposed) { loaded.dispose(); return; }
    texture = loaded;
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    material.map = texture;
    material.needsUpdate = true;
    ready = true;
    resize();
    const image = loaded.image as HTMLImageElement;
    onReady(image.naturalWidth || image.width, image.naturalHeight || image.height);
  }, undefined, () => { if (!disposed) onError(new Error("全景图读取失败，请检查素材或重新载入。")); });
  resize();
  return {
    view(next) { view = { ...next }; if (!disposed) render(); },
    capture(count) {
      if (!ready || disposed) throw new Error("请等待全景图载入后再截图。");
      const original = { ...view };
      const originalSize = renderer.getSize(new THREE.Vector2());
      const ratio = renderer.getPixelRatio();
      const captureWidth = 1536, captureHeight = count === 1 ? Math.round(1536 * originalSize.y / originalSize.x) : 864;
      const images: { canvas: HTMLCanvasElement; yaw: number }[] = [];
      try {
        renderer.setPixelRatio(1);
        renderer.setSize(captureWidth, captureHeight, false);
        camera.aspect = captureWidth / captureHeight;
        for (let index = 0; index < count; index++) {
          view = count === 1 ? original : { yaw: original.yaw + index * 360 / count, pitch: 0, fov: 90 };
          render();
          const canvas = document.createElement("canvas");
          canvas.width = captureWidth; canvas.height = captureHeight;
          const context = canvas.getContext("2d");
          if (!context) throw new Error("无法创建截图画布。");
          context.drawImage(renderer.domElement, 0, 0);
          images.push({ canvas, yaw: (view.yaw % 360 + 360) % 360 });
        }
        return images;
      } finally {
        view = original;
        renderer.setPixelRatio(ratio);
        renderer.setSize(originalSize.x, originalSize.y, false);
        camera.aspect = originalSize.x / originalSize.y;
        render();
      }
    },
    dispose() {
      disposed = true; observer.disconnect();
      renderer.domElement.removeEventListener("webglcontextlost", contextLost);
      texture?.dispose(); material.dispose(); geometry.dispose(); renderer.dispose();
      renderer.domElement.remove();
    },
  };
}
