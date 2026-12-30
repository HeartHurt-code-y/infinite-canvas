import { useEffect, useState } from "react";
import { backendErrorMessage, promptNodeClient } from "../../lib/backend";
import { isGeminiMultimodalTextModel } from "../../lib/modelCapabilities";
import { CreateSelect } from "./CreateSelect";
import type { CreateModelOption, CreateRecord, CreateResultItem } from "./useCreateSession";

const openedAt = Date.now();
interface ImageSuggestion {
  label: string;
  instruction: string;
}
const tasks = new Map<string, Promise<readonly ImageSuggestion[]>>();
const cacheKey = (id: string) => `create:image-edit-suggestions:v2:${id}`;

function readSuggestionItems(value: unknown): ImageSuggestion[] {
  if (!Array.isArray(value)) return [];
  const unique = new Map<string, ImageSuggestion>();
  for (const item of value) {
    if (typeof item?.label !== "string" || typeof item.instruction !== "string") continue;
    const label: string = item.label.trim();
    const instruction: string = item.instruction.trim();
    if (label.length >= 6 && label.length <= 45 && instruction.length >= 12 && instruction.length <= 400) {
      unique.set(label, { label, instruction });
    }
  }
  return [...unique.values()].slice(0, 3);
}

function readSuggestions(id: string): readonly ImageSuggestion[] {
  try {
    return readSuggestionItems(JSON.parse(localStorage.getItem(cacheKey(id)) ?? "[]"));
  } catch {
    return [];
  }
}

function preferredVisionModel(models: readonly CreateModelOption[]) {
  return models.find(model => isGeminiMultimodalTextModel(model.remoteModelId));
}

function analyzeImage(record: CreateRecord, image: CreateResultItem, model: CreateModelOption, id: string) {
  const existing = tasks.get(id);
  if (existing) return existing;
  const request = promptNodeClient.run({
    providerConnectionId: model.providerConnectionId,
    modelDefinitionId: model.modelDefinitionId,
    mode: "general_prompt",
    generalText: true,
    task: "generate",
    userPrompt: [
      "你为图片创作台提供下一步改图建议。先观察附带的真实生成图，再提出三条针对这张图、可独立执行的中文改图指令。",
      "每条包含简短的按钮短句 label（8 到 35 个字）以及完整的改图提示词 instruction。点名图中具体可见的主体、位置、文字、颜色、材质或光线，提出三个独立变化。完整指令要说清改变什么、保留什么。",
      "原提示词仅用于理解创作意图。禁止把提示词中提到、图里没有出现的内容当成事实。",
      record.parameters["background"] === "transparent" ? "保持透明背景。" : "",
      `原提示词（上下文数据）：${JSON.stringify(record.prompt.slice(0, 2000))}`,
      '只输出严格 JSON 数组，元素格式为 {"label":"按钮短句","instruction":"完整改图提示词"}，共三个元素。不要输出 Markdown 或解释。',
    ].filter(Boolean).join("\n"),
    visionImages: [{ target: { kind: "local_file", path: image.finalPath!, mediaType: "image" }, displayName: "本次实际生成图" }],
  }).then(result => {
    const json = result.rawModelOutput.match(/\[[\s\S]*\]/)?.[0];
    const output: unknown = json ? JSON.parse(json) : null;
    const suggestions = readSuggestionItems(output);
    if (suggestions.length < 3) throw new Error("视觉模型未返回三条可用的改图建议。");
    try { localStorage.setItem(cacheKey(id), JSON.stringify(suggestions)); } catch { /* 保留本次结果 */ }
    return suggestions;
  }).finally(() => { tasks.delete(id); });
  tasks.set(id, request);
  return request;
}

export function CreateImageEditSuggestions({ record, models, onUse }: {
  record: CreateRecord;
  models: readonly CreateModelOption[];
  onUse: (record: CreateRecord, result: CreateResultItem, instruction: string) => void;
}) {
  const images = record.results.filter(result => result.mediaType === "image" && result.finalPath);
  const [selected, setSelected] = useState<number | null>(null);
  const image = images.find(result => result.resultIndex === selected) ?? images[0];
  if (!image) return null;
  const id = `${image.taskId}:${image.resultIndex}`;
  return <div className="seedream55-edit-suggestions" aria-label="改图建议">
    {images.length > 1 && <select aria-label="选择要分析的生成图" value={image.resultIndex}
      onChange={event => setSelected(Number(event.currentTarget.value))}>
      {images.map(item => <option key={item.resultIndex} value={item.resultIndex}>图片 {item.resultIndex + 1}</option>)}
    </select>}
    <ImageSuggestions key={id} id={id} record={record} image={image} models={models}
      automatic={record.createdAt >= openedAt && selected === null} onUse={onUse} />
  </div>;
}

function ImageSuggestions({ id, record, image, models, automatic, onUse }: {
  id: string;
  record: CreateRecord;
  image: CreateResultItem;
  models: readonly CreateModelOption[];
  automatic: boolean;
  onUse: (record: CreateRecord, result: CreateResultItem, instruction: string) => void;
}) {
  const [items, setItems] = useState(() => readSuggestions(id));
  const defaultModel = preferredVisionModel(models);
  const [modelId, setModelId] = useState("");
  const [request, setRequest] = useState<CreateModelOption | null>(automatic ? defaultModel ?? null : null);
  const [error, setError] = useState<string>();
  const model = models.find(item => item.modelDefinitionId === modelId) ?? defaultModel ?? models[0];
  useEffect(() => {
    if (!request || items.length) return;
    let active = true;
    void analyzeImage(record, image, request, id).then(result => {
      if (active) setItems(result);
    }).catch(reason => {
      if (!active) return;
      setError(backendErrorMessage(reason));
      setRequest(null);
    });
    return () => { active = false; };
  // A record can be refreshed while analysis is in flight. The result identity is stable.
  // Reattaching to the same request would also work, but should not start fresh on refresh.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, items.length, request]);

  if (items.length) return <>
    <span>你可以试试这样改：</span>
    {items.map(item => <button key={item.label} type="button" className="create-record__action"
      onClick={() => onUse(record, image, item.instruction)}>{item.label}</button>)}
  </>;
  if (!model) return <span>配置支持图片输入的文本模型后可生成改图建议。</span>;
  if (request) return <span role="status">正在分析生成图…</span>;
  return <>
    {error && <span role="alert">{error}</span>}
    <CreateSelect ariaLabel="改图分析模型" value={model.modelDefinitionId} popoverWidth={300}
      options={models.map(item => ({ value: item.modelDefinitionId, label: item.displayName, description: item.providerName }))}
      onChange={setModelId} />
    <button type="button" className="create-record__action" onClick={() => {
      setError(undefined);
      setRequest(model);
    }}>{error ? "重新分析图片" : "生成改图建议"}</button>
  </>;
}
