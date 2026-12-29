import type { MediaReferenceTarget } from "../../lib/backend";
import type { ImageMarkSuggestion } from "../../lib/imageMarks";
import { sameMediaReferenceTarget } from "../../lib/promptReferenceTarget";
import * as v from "valibot";
import type { CanvasLocalEditSource } from "./canvasDerivedImage";

export interface ElementPoint { readonly x: number; readonly y: number }
export interface ElementRect extends ElementPoint { readonly width: number; readonly height: number }
export interface ElementReference { readonly name: string; readonly target: MediaReferenceTarget; readonly previewUrl?: string }
export interface ElementEditRecord {
  readonly id: string;
  readonly selection: "point" | "box" | "brush";
  readonly rect: ElementRect;
  readonly strokes: readonly (readonly ElementPoint[])[];
  readonly brushSize: number;
  readonly label: string;
  readonly action: "modify" | "move" | null;
  readonly prompt: string;
  readonly target?: ElementRect | undefined;
  readonly reference?: ElementReference | undefined;
  readonly approximate?: boolean | undefined;
  readonly candidates?: readonly ImageMarkSuggestion[];
}
export interface ElementEditDocument {
  readonly version: 1;
  readonly sourceIdentity: string;
  readonly records: readonly ElementEditRecord[];
  readonly draft: ElementEditRecord | null;
  readonly recognitionModel?: { readonly providerId: string; readonly modelDefinitionId: string };
}
export interface ElementEditRequest {
  readonly document: ElementEditDocument;
  readonly providerId: string;
  readonly modelDefinitionId: string;
  readonly image: HTMLCanvasElement;
  readonly markup: HTMLCanvasElement | undefined;
  readonly references: readonly ElementReference[];
  readonly prompt: string;
  readonly signal: AbortSignal;
}
export type StartElementEdit = (key: string, source: CanvasLocalEditSource, request: ElementEditRequest) => Promise<void>;
export const ELEMENT_EDIT_MODELS = ["openai/gpt-image-2.6-flare/edit", "openai/gpt-image-2.6-sunburst/edit"] as const;
export const ELEMENT_EDIT_LIMIT = 10;
export const ELEMENT_BOX_MIN_PX = 12;
export const ELEMENT_BRUSH = { min: 1, max: 10, initial: 3 };
export const ELEMENT_CORNERS = ["nw", "ne", "sw", "se"] as const;
export type ElementCorner = typeof ELEMENT_CORNERS[number];
export const ELEMENT_CORNER_LABELS = { nw: "左上", ne: "右上", sw: "左下", se: "右下" };

export function elementRecognitionDetail(bitmap: ImageBitmap, point: ElementPoint) {
  const { width, height } = bitmap;
  const side = Math.max(1, Math.round(Math.min(width, height) * .32));
  // Keep the click centered at the edges too. Canvas clips the portion outside the source.
  const left = Math.round(point.x * width - side / 2);
  const top = Math.round(point.y * height - side / 2);
  const frame = { x: left / width, y: top / height, width: side / width, height: side / height };
  const localPoint = { x: (point.x - frame.x) / frame.width, y: (point.y - frame.y) / frame.height };
  const detailSize = 768;
  const detail = elementCanvas(detailSize, detailSize);
  detail.fillStyle = "#171717";
  detail.fillRect(0, 0, detailSize, detailSize);
  detail.drawImage(bitmap, left, top, side, side, 0, 0, detail.canvas.width, detail.canvas.height);
  const center = { x: localPoint.x * detailSize, y: localPoint.y * detailSize };
  detail.beginPath();
  for (const x of [-1, 1]) for (const y of [-1, 1]) {
    detail.moveTo(center.x + x * 14, center.y + y * 24);
    detail.lineTo(center.x + x * 24, center.y + y * 24);
    detail.lineTo(center.x + x * 24, center.y + y * 14);
  }
  detail.lineWidth = 4;
  detail.strokeStyle = "#171717";
  detail.stroke();
  detail.lineWidth = 2;
  detail.strokeStyle = "#42e8ee";
  detail.stroke();
  return {
    frame,
    point: localPoint,
    dataUrl: detail.canvas.toDataURL("image/png"),
  };
}

export function elementRecognitionPrompt(point: ElementPoint, detailPoint: ElementPoint): string {
  const location = ({ x, y }: ElementPoint) => `[${Math.round(y * 1000)}, ${Math.round(x * 1000)}]`;
  return `识别同一点击位置指向的可见元素。第一张是放大的点击局部（detail），点击位置 [y, x] 是 ${location(detailPoint)}；第二张是全图（overview），同一位置是 ${location(point)}。
局部图中的青色四角标记指向实际点击点。忽略标记本身和超出原图的填充区域。优先找出该点下最小的完整元素。小图标、Logo 符号和字标可各自是一个元素。优先描述所选元素可见的形状和颜色。相邻字样可用来定位，单凭字样无法确认旁边图形的品牌归属。若元素在局部被裁掉，请在全图中标出完整元素。
按从最具体到所属物体的顺序返回最多 5 个包含点击点的候选。每个候选的 view 指明使用哪张图。以该图左上角为原点，宽和高各自映射到 0–1000，bbox 是 [上, 左, 下, 右] 四个整数。仅输出 JSON。
示例：{"suggestions":[{"label":"蓝色杯柄","view":"detail","bbox":[300,420,650,680]}]}。无法识别时返回 {"suggestions":[]}。`;
}

const coordinate = v.pipe(v.number(), v.minValue(0), v.maxValue(1000));
const unit = v.pipe(v.number(), v.minValue(0), v.maxValue(1));
const recognitionResult = v.object({ suggestions: v.array(v.unknown()) });
const recognitionCandidate = v.object({
  label: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(80)),
  view: v.optional(v.picklist(["detail", "overview"]), "detail"),
  bbox: v.unknown(),
});
const recognitionBox = v.union([
  v.tuple([coordinate, coordinate, coordinate, coordinate]),
  v.object({ x: unit, y: unit, width: unit, height: unit }),
]);

export function parseElementRecognition(raw: string, point: ElementPoint, detail: ElementRect): readonly ImageMarkSuggestion[] {
  const text = raw.trim().replace(/^\x60\x60\x60(?:json)?\s*/iu, "").replace(/\s*\x60\x60\x60$/u, "");
  const candidates = v.parse(recognitionResult, JSON.parse(text)).suggestions;
  const suggestions = new Map<string, ImageMarkSuggestion | null>();
  const dx = detail.width * .04, dy = detail.height * .04;
  for (const candidate of candidates) {
    const decoded = v.safeParse(recognitionCandidate, candidate);
    if (!decoded.success) continue;
    const { label, view } = decoded.output;
    if (suggestions.get(label)) continue;
    // Preserve the model's ordering if another view supplies this label's coordinates.
    suggestions.set(label, null);
    const geometry = v.safeParse(recognitionBox, decoded.output.bbox);
    if (!geometry.success) continue;
    const bbox = geometry.output;
    let box: ElementRect;
    if (Array.isArray(bbox)) {
      const [top, left, bottom, right] = bbox;
      box = { x: left / 1000, y: top / 1000, width: (right - left) / 1000, height: (bottom - top) / 1000 };
    } else {
      box = bbox;
    }
    if (view === "detail") {
      box = { x: detail.x + box.x * detail.width, y: detail.y + box.y * detail.height,
        width: box.width * detail.width, height: box.height * detail.height };
    }
    const left = Math.max(0, box.x), top = Math.max(0, box.y);
    const right = Math.min(1, box.x + box.width), bottom = Math.min(1, box.y + box.height);
    // Allow limited coordinate drift, then include the actual click in the selection.
    if (right <= left || bottom <= top ||
      point.x < left - dx || point.x > right + dx || point.y < top - dy || point.y > bottom + dy) continue;
    suggestions.set(label, { label, bbox: elementRect(
      { x: Math.min(left, point.x), y: Math.min(top, point.y) },
      { x: Math.max(right, point.x), y: Math.max(bottom, point.y) },
    ) });
  }
  const [firstLabel] = suggestions.keys();
  // Keep the most specific label even when only a larger item's coordinates were usable.
  if (firstLabel && !suggestions.get(firstLabel)) {
    const width = detail.width / 4, height = detail.height / 4;
    const bbox = clampElementRect({ x: point.x - width / 2, y: point.y - height / 2, width, height });
    suggestions.set(firstLabel, { label: firstLabel, bbox, approximate: true });
  }
  return [...suggestions.values()].filter(candidate => candidate !== null).slice(0, 5);
}

export function elementSourceIdentity(source: CanvasLocalEditSource): string {
  return JSON.stringify("target" in source ? source.target : [source.taskId, source.resultKey, source.finalPath]);
}
export function elementRect(start: ElementPoint, end: ElementPoint): ElementRect {
  return { x: Math.min(start.x,end.x), y: Math.min(start.y,end.y), width: Math.abs(start.x-end.x), height: Math.abs(start.y-end.y) };
}
export function clampElementRect(rect: ElementRect): ElementRect {
  const width = Math.max(0, Math.min(1, rect.width)), height = Math.max(0, Math.min(1, rect.height));
  return { x:Math.max(0,Math.min(1-width,rect.x)), y:Math.max(0,Math.min(1-height,rect.y)), width,height };
}

export function resizeElementRect(rect: ElementRect, point: ElementPoint, corner: ElementCorner,
  size: { readonly width: number; readonly height: number }): ElementRect {
  const west = corner.endsWith("w"), north = corner.startsWith("n");
  const oppositeX = west ? rect.x + rect.width : rect.x;
  const oppositeY = north ? rect.y + rect.height : rect.y;
  const minX = ELEMENT_BOX_MIN_PX / size.width, minY = ELEMENT_BOX_MIN_PX / size.height;
  return elementRect({ x: oppositeX, y: oppositeY }, {
    x: west ? Math.max(0, Math.min(oppositeX - minX, point.x)) : Math.min(1, Math.max(oppositeX + minX, point.x)),
    y: north ? Math.max(0, Math.min(oppositeY - minY, point.y)) : Math.min(1, Math.max(oppositeY + minY, point.y)),
  });
}

export function elementBrushBounds(strokes: ElementEditRecord["strokes"], brushSize: number,
  size: { readonly width: number; readonly height: number }): ElementRect {
  let left = 1, top = 1, right = 0, bottom = 0;
  for (const stroke of strokes) for (const point of stroke) {
    left = Math.min(left, point.x); top = Math.min(top, point.y);
    right = Math.max(right, point.x); bottom = Math.max(bottom, point.y);
  }
  const radius = brushSize * Math.min(size.width, size.height) / 2;
  const padX = radius / size.width, padY = radius / size.height;
  return elementRect({ x: Math.max(0, left - padX), y: Math.max(0, top - padY) },
    { x: Math.min(1, right + padX), y: Math.min(1, bottom + padY) });
}
export function elementCanvas(width: number, height: number): CanvasRenderingContext2D {
  const canvas=document.createElement("canvas"); canvas.width=width; canvas.height=height;
  const context=canvas.getContext("2d"); if(!context) throw new Error("无法创建元素编辑画布。"); return context;
}

/** Transparent visual instructions are sent separately from the original pixels. */
export function drawElementMarkup(context: CanvasRenderingContext2D, records: readonly ElementEditRecord[], draft?: ElementEditRecord | null) {
  const {width,height}=context.canvas;
  context.clearRect(0,0,width,height);
  const draw=(record:ElementEditRecord,index:number)=>{
    const r=record.rect;
    context.strokeStyle="#ff5147"; context.fillStyle="rgba(255,81,71,.16)";
    context.lineWidth=Math.max(2,Math.min(width,height)*.004); context.lineJoin="round"; context.lineCap="round";
    if(record.selection==="brush") {
      context.strokeStyle="rgba(255,81,71,.65)";
      context.lineWidth=Math.max(2,record.brushSize*Math.min(width,height));
      for(const points of record.strokes) {
        const first=points[0]; if(!first)continue;
        context.beginPath();context.moveTo(first.x*width,first.y*height);
        if(points.length===1)context.lineTo(first.x*width+.1,first.y*height);
        for(const point of points.slice(1))context.lineTo(point.x*width,point.y*height);
        context.stroke();
      }
    } else { context.fillRect(r.x*width,r.y*height,r.width*width,r.height*height); context.strokeRect(r.x*width,r.y*height,r.width*width,r.height*height); }
    const radius=Math.max(10,Math.min(width,height)*.018);
    const x=Math.max(radius,Math.min(width-radius,r.x*width)),y=Math.max(radius,Math.min(height-radius,r.y*height));
    context.fillStyle="#ff5147";context.beginPath();context.arc(x,y,radius,0,Math.PI*2);context.fill();
    context.fillStyle="#fff";context.font=`600 ${Math.round(radius*1.25)}px sans-serif`;context.textAlign="center";context.textBaseline="middle";context.fillText(String(index+1),x,y);
    if(record.action==="move"&&record.target) {
      const t=record.target;context.strokeStyle="#08c5eb";context.lineWidth=Math.max(2,Math.min(width,height)*.004);
      context.setLineDash([context.lineWidth*3,context.lineWidth*2]);context.strokeRect(t.x*width,t.y*height,t.width*width,t.height*height);context.setLineDash([]);
      const a={x:(r.x+r.width/2)*width,y:(r.y+r.height/2)*height},b={x:(t.x+t.width/2)*width,y:(t.y+t.height/2)*height};
      context.beginPath();context.moveTo(a.x,a.y);context.lineTo(b.x,b.y);
      const angle=Math.atan2(b.y-a.y,b.x-a.x),length=radius*1.3;
      context.moveTo(b.x-length*Math.cos(angle-.4),b.y-length*Math.sin(angle-.4));context.lineTo(b.x,b.y);context.lineTo(b.x-length*Math.cos(angle+.4),b.y-length*Math.sin(angle+.4));context.stroke();
    }
  };
  records.forEach((record,index)=>draw(draft?.id===record.id?draft:record,index));
  if(draft&&!records.some(record=>record.id===draft.id))draw(draft,records.length);
}

export function compileElementEdits(records:readonly ElementEditRecord[], nativeMarkup: boolean) {
  if (!records.length) throw new Error("请先添加编辑内容。");
  const references:ElementReference[]=[];
  const lines=records.map((record,index)=>{
    if(!record.action||record.action==="modify"&&!record.prompt.trim()||record.action==="move"&&!record.target)throw new Error("请先补全并保存当前编辑内容。");
    const r=record.rect;
    let line=`${index+1}. 红色标注 ${index+1}：${record.label}（左 ${(r.x*100).toFixed(1)}%，上 ${(r.y*100).toFixed(1)}%，宽 ${(r.width*100).toFixed(1)}%，高 ${(r.height*100).toFixed(1)}%）。`;
    if(record.action==="move") {
      const t=record.target!;
      line+=`将该元素完整移动到蓝色目标框（左 ${Math.round(t.x*100)}%，上 ${Math.round(t.y*100)}%，宽 ${Math.round(t.width*100)}%，高 ${Math.round(t.height*100)}%），保持主体身份与外观，按目标大小缩放，自然补全原位置背景。${record.prompt}`;
    }else line+=`修改要求：${record.prompt.trim()}。`;
    if(record.reference) {
      let i=references.findIndex(ref=>sameMediaReferenceTarget(ref.target, record.reference!.target));
      if(i<0){i=references.length;references.push(record.reference);}
      line+=`参考第 ${i+2} 张输入图「${record.reference.name}」完成该区域的修改。`;
    }
    return line;
  });
  if(references.length>15)throw new Error("最多添加 15 张不同的参考图片。");
  const guidance = nativeMarkup ? "透明标注层提供编辑位置。" : "第一张图上的红色和蓝色标记提供编辑位置。";
  const prompt = `按以下要求编辑第一张图。${guidance}红框、笔刷和数字指示源区域，蓝框与箭头指示移动目标。只修改指明的元素，保留选区旁的文字、图形以及其余原始内容。沿用原图画幅，输出去除所有编辑标记的完整图片。\n${lines.join("\n")}`;
  return { references, prompt };
}
