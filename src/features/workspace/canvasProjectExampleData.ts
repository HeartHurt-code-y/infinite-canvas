import type { CanvasDocumentV2 } from "../canvas/canvasStore";
import type { PromptContentDocumentV1 } from "../../lib/promptContent";
import {
  createImageNodeConfig,
  createPromptNodeConfig,
  createVideoNodeConfig,
  DEFAULT_ZOOM,
  type GenNodeData,
} from "./workspaceModel";

type ExampleKind = "prompt" | "image" | "video";

export interface CanvasExampleStep {
  readonly id: string;
  readonly title: string;
  readonly kind: ExampleKind;
  readonly prompt: string;
  readonly column: number;
  readonly row: number;
}

export interface CanvasProjectExample {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly steps: readonly CanvasExampleStep[];
  readonly links: readonly (readonly [string, string])[];
}

export const exampleKindLabels: Readonly<Record<ExampleKind, string>> = {
  prompt: "文本",
  image: "图片",
  video: "视频",
};

export const canvasProjectExamples: readonly CanvasProjectExample[] = [
  {
    id: "rain-studio",
    title: "雨后香水短片",
    description: "从创意简报到两组关键帧，再把静帧变成产品镜头。",
    steps: [
      { id: "brief", title: "创意简报", kind: "prompt", column: 0, row: 0,
        prompt: "为一支无品牌木质调香水设计短片。主题是雨停后的片刻安静。主角是方形透明玻璃瓶，磨砂深绿瓶盖。统一采用冷灰天光和一处琥珀色反射。全片无字幕。" },
      { id: "hero", title: "环境首帧", kind: "image", column: 1, row: 0,
        prompt: "方形透明香水瓶搁在雨后湿润的深色石台上，深绿磨砂瓶盖，背景是失焦的窗框。85mm 等效视角，清晨散射光从右上方进入，暗部保留纹理，横构图。" },
      { id: "detail", title: "瓶身细节", kind: "image", column: 1, row: 1,
        prompt: "近距离拍摄方形香水瓶的玻璃棱角和三滴水。背景虚化，玻璃边缘透出细窄的琥珀反射。不要添加字样或装饰。" },
      { id: "move", title: "缓慢推进", kind: "video", column: 2, row: 0,
        prompt: "以上游图片为起始画面。镜头缓慢向瓶身推进，保持瓶身形状和瓶盖不变，一条窗光沿玻璃边缘扫过，最后在瓶身标识区域前停住。" },
      { id: "drop", title: "水滴特写", kind: "video", column: 2, row: 1,
        prompt: "以上游细节图开始。镜头固定，一滴水沿玻璃棱角缓慢滑落，背景光从冷灰过渡到微暖。焦点始终停在玻璃表面，末尾留出一拍静止。" },
    ],
    links: [["brief", "hero"], ["brief", "detail"], ["hero", "move"], ["detail", "drop"]],
  },
  {
    id: "trail-coffee",
    title: "山径咖啡主视觉",
    description: "用同一份视觉方向，制作横版主图与竖版海报。",
    steps: [
      { id: "direction", title: "视觉方向", kind: "prompt", column: 0, row: 0,
        prompt: "为一款随身山野咖啡制作宣传图。米白色无字纸袋，墨绿色封条，清晨、松木和略带湿气的空气。保留自然颗粒和有尺度的留白。" },
      { id: "hero", title: "横版主图", kind: "image", column: 1, row: 0,
        prompt: "米白咖啡纸袋置于松木长凳左侧，右侧保留约一半画面供后期排标题。斜射的清晨自然光，远处山径柔和虚化，横向广告构图。" },
      { id: "poster", title: "竖版海报", kind: "image", column: 1, row: 1,
        prompt: "米白咖啡纸袋居于画面下部，松针与露水点缀，远处有墨绿色森林。上方留白用于后期排字，将产品的形状、封条颜色和上一版保持一致。" },
    ],
    links: [["direction", "hero"], ["hero", "poster"]],
  },
];

export function createCanvasExampleDocument(example: CanvasProjectExample): CanvasDocumentV2 {
  const keys = new Map(example.steps.map(step => [step.id, "gen-" + crypto.randomUUID()]));
  const promptContents: Record<string, PromptContentDocumentV1> = {};
  const selection = { providerId: "", modelDefinitionId: "" };
  const genNodes: GenNodeData[] = example.steps.map(step => {
    const key = keys.get(step.id)!;
    const base = { key, name: step.title, x: 120 + step.column * 740, y: 100 + step.row * 440 };
    promptContents[key] = { schema: "prompt-content", version: 1, items: [{ kind: "text", text: step.prompt }] };
    switch (step.kind) {
      case "prompt":
        return { ...base, kind: "prompt", config: { ...createPromptNodeConfig(selection, false), sourcePrompt: step.prompt } };
      case "image":
        return { ...base, kind: "image", config: createImageNodeConfig(selection, false) };
      case "video":
        return { ...base, kind: "video", config: createVideoNodeConfig(selection, false) };
    }
  });
  return {
    version: 2,
    assetNodes: [],
    genNodes,
    resultNodes: [],
    assetEdges: example.links.map(([from, to]) => ({
      id: "edge-" + crypto.randomUUID(), fromKey: keys.get(from)!, toKey: keys.get(to)!,
    })),
    view: { zoom: DEFAULT_ZOOM, pan: { x: 0, y: 0 } },
    promptContents,
  };
}
