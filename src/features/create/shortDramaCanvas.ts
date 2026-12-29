import { sendCreateToolResultToCanvas } from "../../lib/createToolCanvasBridge";
import { canvasDocumentRepository, isCanvasDocumentNotFound } from "../canvas/canvasDocumentRepository";
import { emptyDirectorScene } from "../workspace/directorScene";
import { DEFAULT_ZOOM } from "../workspace/workspaceModel";

export async function openShortDramaDirector(projectId: string, episode: number, title: string, prompt: string) {
  const id = `canvas-drama-${projectId}-${episode}`;
  try {
    await canvasDocumentRepository.get(id);
  } catch (error) {
    if (!isCanvasDocumentNotFound(error)) throw error;
    await canvasDocumentRepository.save({ id, title, expectedRevision: 0, document: {
      version: 2, assetNodes: [], genNodes: [], resultNodes: [], assetEdges: [], promptContents: {},
      view: { zoom: DEFAULT_ZOOM, pan: { x: 0, y: 0 } },
      directorNodes: [{ key: `director-${projectId}-${episode}`, kind: "director", name: "3D 导演台",
        x: 80, y: 80, scene: emptyDirectorScene(), prompt, panoramaKey: null, previewUrl: null }],
    } });
  }
  await sendCreateToolResultToCanvas({ kind: "open", canvasId: id });
}
