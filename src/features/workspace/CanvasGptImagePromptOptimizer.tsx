import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import { promptNodeClient, subscribeGenerationTextDeltas, type PromptVisionImageInput, type ProviderCatalogEntry } from "../../lib/backend";
import { canvasImagePresetLabel, canvasImagePreset } from "../../lib/canvasImagePresets";
import { chooseImagePromptTemplate, findImagePromptCases, loadImagePromptLibrary, type ImagePromptCase } from "../../lib/gptImagePromptLibrary";
import { buildImagePromptOptimizationRequest, editPreparedImagePrompt, prepareImagePrompt, type ImagePromptOptimizationStyle } from "../../lib/gptImagePromptOptimization";
import { klingImagePromptMode, klingImagePromptSkills, type KlingImagePromptMode } from "../../lib/klingImagePromptOptimization";
import { modelParameterCapabilities, moyuKlingImageDisplayParameters, resolvedParameterValue } from "../../lib/modelCapabilities";
import type { PromptContentEditorSession } from "../../lib/promptContent";
import { toast } from "../../lib/toast";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import { copyTextToDesktopClipboard } from "./desktopActions";
import type { ConnectedAssetInput, GenNodeData, ImageNodeConfig, InheritedAssetInput } from "./workspaceModel";
import "./CanvasGptImagePromptOptimizer.css";

type ImageNode = Extract<GenNodeData, { kind: "image" }>;
type ImageInput = ConnectedAssetInput | InheritedAssetInput;

const modes = [
  { value: "balanced", label: "均衡优化" },
  { value: "faithful", label: "严格保留原意" },
  { value: "creative", label: "创意拓展" },
] as const;

function contextFor(node: ImageNode, catalog: readonly ProviderCatalogEntry[], inputs: readonly ImageInput[], source: ReturnType<typeof prepareImagePrompt>, klingMode: KlingImagePromptMode | null) {
  const model = catalog.find(entry => entry.provider.id === node.config.modelSelection.providerId)
    ?.models.find(item => item.definitionId === node.config.modelSelection.modelDefinitionId);
  const operation = node.config.imageMode === "image_to_image" || node.config.styleReference
    || inputs.some(input => input.kind === "image" || input.kind === "video") || source.references.some(({ item }) =>
    (item.kind === "media_reference" || item.kind === "attachment") && item.target.mediaType === "image")
    ? "image_to_image" : "text_to_image";
  const capabilities = model ? modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId) : [];
  const fields = klingMode
    ? moyuKlingImageDisplayParameters(capabilities, node.config.parameterValues)
    : capabilities.filter(item => /^(aspect_ratio|aspectRatio|ratio|size|width|height|resolution|quality|background|output_format|outputFormat)$/i.test(item.key));
  const preset = canvasImagePreset(node.config.imagePreset?.scene);
  const parameters = Object.fromEntries(fields.map(item => [item.key, klingMode && item.key === "n"
    ? node.config.generationCount : resolvedParameterValue(item, node.config.parameterValues)]));
  if (klingMode) parameters["result_type"] = klingMode;
  return {
    targetModel: model?.remoteModelId,
    nodeOperation: operation,
    imagePreset: preset && canvasImagePresetLabel(preset, node.config.imagePreset?.options),
    panorama: node.config.panoramaEnabled || undefined,
    styleReference: node.config.styleReference?.name,
    parameters,
    connectedReferences: inputs.map((input, index) => ({ index: index + 1, name: input.name, type: input.kind })),
  };
}

function referenceImages(inputs: readonly ImageInput[], source: ReturnType<typeof prepareImagePrompt>) {
  const images = new Map<string, PromptVisionImageInput>();
  const add = (target: PromptVisionImageInput["target"], displayName: string) => {
    if (target?.mediaType !== "image") return;
    const { canvasNodeKey: _key, ...identity } = target;
    const key = JSON.stringify(identity);
    if (!images.has(key)) images.set(key, { target, displayName });
  };
  for (const [index, input] of inputs.entries()) add(input.target, `参考图 ${index + 1}：${input.name}`);
  for (const { item, token, label } of source.references) {
    if (item.kind === "media_reference" || item.kind === "attachment") add(item.target, `${label} ${token}`);
  }
  return [...images.values()];
}

function inputIdentity(node: ImageNode, inputs: readonly ImageInput[]) {
  const { modelSelection, parameterValues, generationCount, imagePreset, imageMode, panoramaEnabled, styleReference, imageMarks } = node.config;
  return JSON.stringify([modelSelection, parameterValues, generationCount, imagePreset, imageMode, panoramaEnabled, styleReference, imageMarks,
    inputs.map(input => [input.key, input.name, input.target])]);
}

export function CanvasImagePromptOptimizer({ canvasId, node, inputs, sessionRef, providerCatalog, triggerRef, onChange, onClose, open, title, klingImage }: {
  readonly canvasId: string;
  readonly node: ImageNode;
  readonly inputs: readonly ImageInput[];
  readonly sessionRef: RefObject<PromptContentEditorSession | null>;
  readonly providerCatalog: readonly ProviderCatalogEntry[];
  readonly triggerRef: RefObject<HTMLButtonElement | null>;
  readonly onChange: (config: ImageNodeConfig) => void;
  readonly onClose: (running: boolean) => void;
  readonly open: boolean;
  readonly title: string;
  readonly klingImage: boolean;
}) {
  const taskIdRef = useRef<string | null>(null);
  const close = useCallback(() => onClose(taskIdRef.current !== null), [onClose]);
  const trap = useModalFocusTrap({ active: open, onEscape: close, returnFocusRef: triggerRef });
  const libraryQuery = useQuery({ queryKey: ["gpt-image-prompt-library"], queryFn: loadImagePromptLibrary,
    enabled: open && !klingImage, staleTime: Infinity, retry: false });
  const library = klingImage ? undefined : libraryQuery.data;
  const [sourceDoc, setSourceDoc] = useState(() => sessionRef.current?.snapshot() ?? null);
  const source = useMemo(() => sourceDoc ? prepareImagePrompt(sourceDoc, klingImage) : null, [sourceDoc, klingImage]);
  const visibleOriginal = source?.preview(source.brief) ?? "";
  const models = providerCatalog.filter(entry => entry.provider.enabled).flatMap(entry =>
    entry.models.filter(model => model.operations.includes("text_generation")).map(model => ({
      value: JSON.stringify([entry.provider.id, model.definitionId]),
      label: `${entry.provider.displayName} · ${model.displayName}`,
      providerId: entry.provider.id, modelId: model.definitionId,
    })));
  const [model, setModel] = useState("");
  const selected = models.find(item => item.value === model) ?? (!model
    ? models.find(item => item.providerId === node.config.modelSelection.providerId) ?? models[0] : undefined);
  const [style, setStyle] = useState<ImagePromptOptimizationStyle>("balanced");
  const [klingSkillId, setKlingSkillId] = useState("");
  const klingMode = klingImage ? klingImagePromptMode(node.config.parameterValues) : null;
  const klingSkills = klingMode ? klingImagePromptSkills(klingMode) : [];
  const klingSkill = klingSkills.find(item => item.value === klingSkillId) ?? klingSkills[0];
  const [templateId, setTemplateId] = useState("");
  const [notes, setNotes] = useState("");
  const [caseSearch, setCaseSearch] = useState("");
  const [casePage, setCasePage] = useState(0);
  const [caseIds, setCaseIds] = useState<readonly number[]>([]);
  const [readImages, setReadImages] = useState(true);
  const [streamingOutput, setStreamingOutput] = useState<string | null>(null);
  const busy = streamingOutput !== null;
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && !busy) setSourceDoc(sessionRef.current?.snapshot() ?? null);
    wasOpen.current = open;
  }, [open, busy]);
  useEffect(() => subscribeGenerationTextDeltas(({ taskId, delta }) => {
    if (taskIdRef.current !== taskId) return;
    setStreamingOutput(current => current === null ? null : current + delta);
  }), []);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<{
    snapshot: string; identity: string; original: ReturnType<typeof prepareImagePrompt>;
    template: string; cases: readonly ImagePromptCase[];
  } | null>(null);
  const [output, setOutput] = useState("");
  const template = useMemo(() => library ? library.templates.find(item => item.id === templateId)
    ?? chooseImagePromptTemplate(library, `${visibleOriginal}\n${notes}`) : undefined, [library, templateId, visibleOriginal, notes]);
  const ranked = useMemo(() => library ? findImagePromptCases(library, `${visibleOriginal}\n${notes}`, template).slice(0, 2) : [],
    [library, visibleOriginal, notes, template]);
  const chosenCases = caseIds.length ? caseIds.flatMap(id => library?.cases.find(item => item.id === id) ?? []) : ranked;
  const matchingCases = useMemo(() => {
    const search = caseSearch.trim();
    if (!library || !search) return library?.cases ?? [];
    const id = /^#?(\d+)$/u.exec(search)?.[1];
    return id ? library.cases.filter(item => item.id === Number(id)) : findImagePromptCases(library, search);
  }, [library, caseSearch]);
  const readCount = source ? referenceImages(inputs, source).length : 0;
  const selectIcons = {
    chevronIcon: <LibTVMediaIcon name="icon-chevron-down-small" size={12} />,
    selectedIcon: <LibTVMediaIcon name="check" size={12} />,
  };
  const hasBrief = Boolean(sourceDoc?.items.some(item => item.kind === "text" && item.text.trim()) || notes.trim());
  const canOptimize = Boolean((klingSkill || library) && selected && hasBrief);

  const optimize = async () => {
    const session = sessionRef.current;
    if (taskIdRef.current || !canOptimize || !selected || !session) return;
    const snapshot = session.snapshot();
    const prepared = source ?? prepareImagePrompt(snapshot, klingImage);
    const visionImages = readImages ? referenceImages(inputs, prepared) : [];
    const context = contextFor(node, providerCatalog, inputs, prepared, klingMode);
    const identity = inputIdentity(node, inputs);
    const userPrompt = buildImagePromptOptimizationRequest({ source: prepared, notes: notes.trim(), style, settings: context,
      template, cases: chosenCases, visionImages, kling: klingMode && klingSkill ? { mode: klingMode, skill: klingSkill.value } : undefined });
    const taskId = crypto.randomUUID();
    taskIdRef.current = taskId;
    setStreamingOutput("");
    setError(null);
    setResult(null);
    setOutput("");
    try {
      const response = await promptNodeClient.run({
        canvasId, sourceNodeId: `${node.key}:${klingImage ? "kling-image" : "gpt-image"}-prompt-optimization`, providerConnectionId: selected.providerId,
        modelDefinitionId: selected.modelId, generalText: true, mode: "general_prompt", task: "optimize", userPrompt, visionImages,
      }, taskId);
      const refined = response.optimizedPrompt.trim();
      if (!refined) throw new Error("文本模型没有返回提示词，原提示词已保留。");
      if (/^(?:!\[[^\]\n]*\]\([^\n]+\)(?:[_\d]+)?|https?:\/\/\S+)$/u.test(refined)) {
        throw new Error("文本模型只返回了链接，未返回提示词。请换一个支持当前输入的文本模型。");
      }
      prepared.rebuild(refined);
      setResult({ snapshot: JSON.stringify(snapshot), identity, original: prepared,
        template: klingSkill?.label ?? template?.title.zh ?? "通用场景", cases: chosenCases });
      setOutput(refined);
    } catch (failure) { setError(failure); }
    finally {
      taskIdRef.current = null;
      setStreamingOutput(null);
    }
  };

  const apply = () => {
    const session = sessionRef.current;
    if (!result || !session || taskIdRef.current) return;
    try {
      const current = session.snapshot();
      if (JSON.stringify(current) !== result.snapshot || inputIdentity(node, inputs) !== result.identity) {
        throw new Error("提示词、素材或图片设置已变化。请重新打开优化面板，按当前内容优化。");
      }
      session.restore(result.original.rebuild(output.trim()));
      // The modal is outside the canvas viewport, so schedule a document save explicitly.
      onChange({ ...node.config });
      onClose(false);
      toast.success("已应用优化后的图片提示词");
    } catch (failure) { setError(failure); }
  };

  if (!open) return null;
  const visibleOutput = result ? result.original.preview(output) : source?.preview(streamingOutput ?? "") ?? "";
  return createPortal(<div className="canvas-video-modal-scrim">
    <div ref={trap.ref} {...trap.containerProps} className="canvas-video-modal canvas-image-optimize" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}>
      <header><strong>{title}</strong>
        <button type="button" aria-label="关闭图片提示词优化" onClick={close}><LibTVMediaIcon name="close" size={16} /></button>
      </header>
      <p>{klingImage ? "按可灵 Image 4.0 官方指南改写。预览后可应用到当前图片节点。"
        : "按 GPT Image 系列的构图、图像编辑和文字排版要求改写提示词。预览后可应用到原图片节点。"}</p>
      <div className="canvas-image-optimize__settings">
        <label>优化使用的文本模型<CanvasSelect {...selectIcons} ariaLabel="优化使用的文本模型" value={selected?.value ?? ""}
          options={models.length ? models : [{ value: "", label: "请先配置文本模型" }]} disabled={busy} onChange={setModel} /></label>
        <label>优化力度<CanvasSelect {...selectIcons} ariaLabel="优化力度" value={style} options={modes} disabled={busy}
          onChange={value => { if (value === "balanced" || value === "faithful" || value === "creative") setStyle(value); }} /></label>
        {klingSkill ? <label>创作 Skill<CanvasSelect {...selectIcons} ariaLabel="可灵创作 Skill" value={klingSkill.value}
          options={klingSkills} disabled={busy || klingSkills.length === 1} onChange={setKlingSkillId} /></label>
          : <label>模板<CanvasSelect {...selectIcons} ariaLabel="图片提示词模板" value={templateId}
            options={[{ value: "", label: template ? `自动匹配 · ${template.title.zh}` : "自动匹配" },
              ...(library?.templates.map(item => ({ value: item.id, label: item.title.zh })) ?? [])]} disabled={busy || !library} onChange={setTemplateId} /></label>}
      </div>
      <label>补充要求（可选）<textarea aria-label="补充要求（可选）" rows={2} value={notes} disabled={busy} onChange={event => setNotes(event.target.value)}
        placeholder="例如：保留瓶身与标签，只换背景；标题逐字显示「春日限定」" /></label>
      {readCount > 0 ? <label className="canvas-image-optimize__vision">
        <input type="checkbox" checked={readImages} disabled={busy} onChange={event => setReadImages(event.target.checked)} />
        将 {readCount} 张参考图交给所选文本模型分析（需要模型支持图片输入）
      </label> : null}
      {library && <details className="canvas-image-optimize__cases">
        <summary>参考案例 · {caseIds.length ? `手选 ${caseIds.length} 条` : "自动匹配"} · 共 {library.cases.length} 条</summary>
        <p>{chosenCases.length ? chosenCases.map(item => `#${item.id} ${item.title}`).join(" · ") : "暂无匹配案例，将按需求直接优化。"}</p>
        <label>搜索案例<input type="search" value={caseSearch} disabled={busy} placeholder="搜编号、主题、风格或场景"
          onChange={event => { setCaseSearch(event.target.value); setCasePage(0); }} /></label>
        <ul>{matchingCases.slice(casePage * 5, casePage * 5 + 5).map(item => <li key={item.id}>
          <button type="button" aria-pressed={caseIds.includes(item.id)} disabled={busy || (caseIds.length >= 3 && !caseIds.includes(item.id))}
            onClick={() => setCaseIds(ids => ids.includes(item.id) ? ids.filter(id => id !== item.id) : [...ids, item.id])}>#{item.id} {item.title}</button>
        </li>)}</ul>
        <div className="canvas-image-optimize__pagination">
          <button type="button" disabled={!casePage} onClick={() => setCasePage(value => value - 1)}>上一页</button>
          <span>{matchingCases.length ? `${casePage + 1} / ${Math.ceil(matchingCases.length / 5)}` : "没有匹配案例"}</span>
          <button type="button" disabled={(casePage + 1) * 5 >= matchingCases.length} onClick={() => setCasePage(value => value + 1)}>下一页</button>
          {caseIds.length > 0 && <button type="button" disabled={busy} onClick={() => setCaseIds([])}>恢复自动匹配</button>}
        </div>
      </details>}
      <div className="canvas-image-optimize__preview">
        <label>原提示词<textarea aria-label="原提示词" rows={6} value={visibleOriginal} disabled={busy}
          onChange={event => { if (sourceDoc && source) setSourceDoc(editPreparedImagePrompt(sourceDoc, source, event.target.value)); }}
          placeholder="也可以只填补充要求，从创意生成提示词。" /></label>
        <label>优化结果<textarea aria-label="优化结果" rows={6} value={visibleOutput} readOnly={!result || result.original.references.length > 0}
          onChange={event => setOutput(event.target.value)} placeholder={busy ? "等待模型输出…" : "优化结果将在此预览"} /></label>
      </div>
      {result && <small>本次采用：{result.template}{result.cases.length ? ` · 案例 ${result.cases.map(item => `#${item.id}`).join("、")}` : ""}
        {result.original.references.length ? " · 应用后可在节点里编辑，素材绑定会保留。" : ""}</small>}
      {!klingImage && libraryQuery.error && <ErrorAlert error={libraryQuery.error} action={<button type="button" onClick={() => { void libraryQuery.refetch(); }}>重新读取</button>} />}
      {error ? <ErrorAlert error={error} hint="原提示词未改动。可在任务历史中核对本次文本请求。" /> : null}
      <p role="status">{busy ? (streamingOutput ? "正在接收优化结果…" : "正在等待文本模型返回正文…")
        : !klingImage && libraryQuery.isPending ? "正在读取内置模板和案例…"
        : result ? "优化完成，可先对照原文。" : "优化只调用文本模型，出图需在图片节点单独提交。"}</p>
      <footer>
        {result && <button type="button" disabled={!output.trim()} onClick={() => {
          void copyTextToDesktopClipboard(result.original.preview(output)).then(() => toast.success("已复制优化结果")).catch(setError);
        }}>复制结果</button>}
        {busy ? <button type="button" onClick={close}>后台继续</button>
          : <button type="button" disabled={!canOptimize} onClick={() => { void optimize(); }}>{result ? "重新优化" : "开始优化"}</button>}
        {result && <button type="button" disabled={!output.trim()} onClick={apply}>应用到图片节点</button>}
      </footer>
    </div>
  </div>, document.body);
}
