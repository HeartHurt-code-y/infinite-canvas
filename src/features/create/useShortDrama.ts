import { useEffect, useRef, useState } from "react";
import {
  backendErrorMessage, frontendLog, generationClient, textGenerationClient, type GenerationTaskProgress,
} from "../../lib/backend";
import { modelParameterCapabilities, type ModelParameterValue } from "../../lib/modelCapabilities";
import { videoPreparationClient } from "../../lib/videoPreparation";
import type { SharedProductionAsset } from "../../lib/sharedProductionAssets";
import { isLiveStatus } from "./createModel";
import { shortDramaRestyleMode, shortDramaRestyleRole, splitDramaOutput, type DramaDocument, type DramaDocuments, type DramaMode } from "./shortDramaModel";
import { buildSubmitParameters, referenceTargetOf, type CreateModelOption, type CreateReference } from "./useCreateSession";
import { remakeEpisodes, type DramaRemake } from "./shortDramaRemakeModel";
import type { RemakeReferenceKind } from "./shortDramaRemakeReference";
import type { DramaTimelineDraft } from "./ShortDramaTimeline";
import type { DramaSoundtrack } from "./shortDramaSoundtrack";
import { applySharedAssetToDrama, preserveSharedDramaDefinitions } from "./shortDramaSharedAssets";

const projectStorage = "infinite-canvas.short-drama.projects.v1";

export interface DramaPreferences {
  style: string;
  styleDescription?: string;
  ratio: string;
  market: string;
  episodes: number;
  modelKey: string;
  skill?: string;
  topics?: string[];
}
export const defaultDramaPreferences: DramaPreferences = { style: "", ratio: "", market: "中国", episodes: 10, modelKey: "" };
export const dramaModelKey = (model: CreateModelOption) => `${model.providerConnectionId}:${model.modelDefinitionId}`;

interface DramaMessage {
  id: string;
  prompt: string;
  answer?: string;
  error?: string;
  target?: DramaDocument;
  assistantThread?: string;
  episode?: number;
  taskId?: string;
  startedAt: number;
}

export interface ProductionMedia {
  reference?: CreateReference;
  sharedAssetId?: string;
  remakeSource?: CreateReference;
  remakeReferenceKind?: RemakeReferenceKind;
  referencePreviewPath?: string;
  referenceRequest?: { id: string; startedAt: number };
  inputs?: readonly CreateReference[];
  inlineReferences?: Record<string, CreateReference>;
  variants?: readonly CreateReference[];
  taskId?: string;
  error?: string;
}
export interface DramaAssembly {
  id: string;
  path?: string;
  error?: string;
}

export interface DramaCharacterLook {
  id: string;
  name: string;
  description: string;
}

export interface DramaProject {
  id: string;
  title: string;
  mode: DramaMode;
  preferences: DramaPreferences;
  docs: DramaDocuments;
  references: readonly CreateReference[];
  messages: DramaMessage[];
  versions: { id: string; docs: DramaDocuments; time: number }[];
  videoPath?: string;
  remake?: DramaRemake;
  production?: Record<string, ProductionMedia>;
  libraryAssets?: readonly CreateReference[];
  directorEpisodes?: readonly number[];
  assembly?: DramaAssembly;
  episodeAssemblies?: Record<number, DramaAssembly>;
  seriesAssembly?: DramaAssembly;
  episodePlans?: Record<number, string>;
  episodePlanHistory?: Record<number, { id: string; text: string; time: number }[]>;
  episodeTimelines?: Record<number, DramaTimelineDraft>;
  episodeSoundtracks?: Record<number, DramaSoundtrack>;
  episodeScoreAssets?: Record<number, readonly DramaSoundtrack[]>;
  characterLooks?: Record<string, DramaCharacterLook[]>;
  productionModels?: Partial<Record<"image" | "video", string>>;
  scriptDecisionFor?: string;
  assistantModelKey?: string;
  updatedAt: number;
}

export function readShortDramaProjects(): DramaProject[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(projectStorage) ?? "[]");
    return Array.isArray(value) ? value.filter(project => typeof project?.id === "string" &&
      project.docs && project.preferences && Array.isArray(project.messages) && Array.isArray(project.versions)) : [];
  } catch { return []; }
}

function videoPath(progress: GenerationTaskProgress) {
  return progress.results.find(item => item.mediaType === "video" && item.finalPath)?.finalPath;
}

export function useShortDrama() {
  const [projects, setProjects] = useState(readShortDramaProjects);
  const [projectId, setProjectId] = useState(() => new URLSearchParams(window.location.search).get("shortDramaProject") ?? "");
  const [syncIssue, setSyncIssue] = useState("");
  const [pollIssue, setPollIssue] = useState("");
  const [localBusy, setLocalBusy] = useState(false);
  const [cancelableTaskId, setCancelableTaskId] = useState<string | null>(null);
  const submitting = useRef(false);
  const project = projects.find(item => item.id === projectId);
  const pending = project?.messages.find(item => item.taskId && !item.answer && !item.error);

  useEffect(() => {
    const location = new URL(window.location.href);
    const before = location.search;
    if (project) location.searchParams.set("shortDramaProject", project.id);
    else location.searchParams.delete("shortDramaProject");
    if (location.search !== before) window.history.replaceState(window.history.state, "", location);
  }, [project?.id]);

  useEffect(() => {
    try {
      localStorage.setItem(projectStorage, JSON.stringify(projects));
      setSyncIssue("");
    } catch { setSyncIssue("本机项目存储已满或不可用，请先导出剧本以保留改动。"); }
  }, [projects]);

  function update(id: string, apply: (item: DramaProject) => DramaProject) {
    setProjects(current => current.map(item => item.id === id ? { ...apply(item), updatedAt: Date.now() } : item));
  }

  useEffect(() => {
    if (!projectId || !pending?.taskId) return;
    const taskId = pending.taskId;
    const messageId = pending.id;
    let mounted = true;
    let timer: number | undefined;
    async function poll() {
      try {
        const progress = await generationClient.getProgress(taskId);
        if (!mounted) return;
        setPollIssue("");
        setCancelableTaskId(progress.summary.canCancelUpstream ? taskId : null);
        if (isLiveStatus(progress.summary.status) || progress.results.some(item => item.saveStatus === "pending" || item.saveStatus === "writing")) {
          timer = window.setTimeout(() => void poll(), 1700);
          return;
        }
        const output = progress.textOutput?.optimizedPrompt?.trim() || progress.textOutput?.rawModelOutput?.trim();
        const path = videoPath(progress);
        const incomplete = output ? await generationClient.get(taskId).then(detail => detail.calls.some(call =>
          /"(?:finishReason|finish_reason)"\s*:\s*"(?:PROHIBITED_CONTENT|SAFETY|RECITATION|MAX_TOKENS|content_filter|length)"/i.test(call.rawResponse ?? ""),
        ), () => false) : false;
        if (!mounted) return;
        update(projectId, item => {
          const turn = item.messages.find(message => message.id === messageId);
          if (!turn || turn.error || turn.answer) return item;
          const answer = output ? (turn.assistantThread ? output : "文本已生成。") : (path ? "转绘完成，视频已保存到本机。" : "");
          const error = incomplete ? "供应商提前结束了本次输出，已保留收到的部分。请检查内容后再决定是否继续。"
            : answer ? "" : progress.summary.status === "succeeded"
            ? "任务已结束，但没有可用的产物。" : (progress.finalError
              ? backendErrorMessage(progress.finalError) : progress.summary.status === "cancelled" ? "已停止。" : "任务未完成，请检查供应商记录。");
          const nextDocs = output && !turn.assistantThread ? splitDramaOutput(output, turn.target) : null;
          const episodePlan = turn.episode && nextDocs?.shots
            ? { ...item.episodePlans, [turn.episode]: nextDocs.shots } : null;
          if (episodePlan && nextDocs) delete nextDocs.shots;
          if (nextDocs && item.mode === "import" && item.messages[0]?.id === turn.id) delete nextDocs.script;
          if (nextDocs?.assets !== undefined) nextDocs.assets = preserveSharedDramaDefinitions(item, nextDocs.assets);
          return {
            ...item,
            ...(episodePlan ? { episodePlans: episodePlan } : {}),
            docs: nextDocs ? { ...item.docs, ...nextDocs } : item.docs,
            versions: nextDocs && Object.values(item.docs).some(Boolean)
              ? [{ id: messageId, docs: item.docs, time: Date.now() }, ...item.versions] : item.versions,
            ...(path ? { videoPath: path } : {}),
            messages: item.messages.map(message => message.id === messageId
              ? { ...message, ...(answer ? { answer } : {}), ...(error ? { error } : {}) } : message),
          };
        });
      } catch {
        if (!mounted) return;
        setPollIssue("暂时无法读取任务状态，正在重新查询。");
        timer = window.setTimeout(() => void poll(), 3500);
      }
    }
    void poll();
    return () => { mounted = false; window.clearTimeout(timer); };
  }, [pending?.id, pending?.taskId, projectId]);

  async function submit(input: {
    mode: DramaMode;
    prompt: string;
    displayPrompt: string;
    title: string;
    model: CreateModelOption;
    preferences: DramaPreferences;
    references: readonly CreateReference[];
    sharedAssets?: readonly SharedProductionAsset[];
    sourceScript?: string;
    target?: DramaDocument;
    episode?: number;
    existing?: DramaProject;
    assistantThread?: string;
  }) {
    if (submitting.current) return;
    submitting.current = true;
    setPollIssue("");
    setLocalBusy(true);
    const id = input.existing?.id ?? crypto.randomUUID();
    const message: DramaMessage = { id: crypto.randomUUID(), prompt: input.displayPrompt, startedAt: Date.now(),
      ...(input.target ? { target: input.target } : {}), ...(input.episode ? { episode: input.episode } : {}),
      ...(input.assistantThread ? { assistantThread: input.assistantThread } : {}) };
    if (input.existing) {
      update(id, item => ({ ...item, ...(!input.assistantThread ? { preferences: input.preferences, references: input.references } : {}),
        messages: [...item.messages, message] }));
    } else {
      const created: DramaProject = {
        id, title: input.title, mode: input.mode, preferences: input.preferences, docs: input.sourceScript ? { script: input.sourceScript } : {},
        references: input.references, messages: [message], versions: [], updatedAt: Date.now(),
      };
      setProjects(current => [(input.sharedAssets ?? []).reduce(applySharedAssetToDrama, created), ...current]);
    }
    setProjectId(id);
    try {
      const common = {
        canvasId: `short-drama-${id}`,
        sourceNodeId: message.id,
        providerConnectionId: input.model.providerConnectionId,
        modelDefinitionId: input.model.modelDefinitionId,
      };
      let taskId: string;
      if (input.mode === "restyle") {
        const reference = input.references[0];
        if (!reference || reference.mediaType !== "video") throw new Error("请先添加一段视频。");
        const operation = "video_generation" as const;
        const videoTaskType = shortDramaRestyleMode(input.model, Boolean(input.preferences.ratio));
        if (!videoTaskType) throw new Error("当前模型未接入对应的视频转绘方式。请更换模型或画面比例。");
        const capabilities = modelParameterCapabilities(input.model.operationSchema, operation, input.model.remoteModelId);
        const ratio = capabilities.find(item => ["ratio", "aspect_ratio", "aspectRatio"].includes(item.key));
        const target = referenceTargetOf(reference);
        const values: Record<string, ModelParameterValue> = {};
        if (input.preferences.ratio) {
          if (!ratio || (ratio.options.length && !ratio.options.some(option => option.value === input.preferences.ratio))) {
            throw new Error("当前转绘模型不支持此画面比例。请更换模型或选择默认比例。");
          }
          values[ratio.key] = input.preferences.ratio;
          const duration = capabilities.find(item => item.key === "duration");
          if (duration) {
            const source = await videoPreparationClient.probe(target);
            const seconds = Math.round(source.durationSeconds);
            if (seconds < (duration.minimum ?? 1) || seconds > (duration.maximum ?? 15)) {
              throw new Error("原片时长超出当前模型在指定画幅下的范围。请先裁剪视频，或选择默认比例。");
            }
            if (!duration.options.length || duration.options.some(option => option.value === seconds)) values[duration.key] = seconds;
          }
        }
        const parameters = buildSubmitParameters(capabilities, values, true);
        taskId = await generationClient.start({
          ...common, clientTaskId: message.id, operation, outputName: input.title,
          videoTaskType,
          prompt: [{ kind: "text", text: input.prompt }],
          parameters,
          explicitMedia: [{ target, role: shortDramaRestyleRole(input.model, videoTaskType),
            displayNameSnapshot: reference.name, typePosition: 1, contentIndex: 1 }],
        });
      } else {
        taskId = await textGenerationClient.start({ ...common, userPrompt: input.prompt,
          referenceInputs: input.references.map(reference => ({ target: referenceTargetOf(reference), displayName: reference.name })) });
      }
      update(id, item => ({ ...item, messages: item.messages.map(turn => turn.id === message.id ? { ...turn, taskId } : turn) }));
    } catch (error) {
      const reason = backendErrorMessage(error);
      frontendLog("warn", `[short-drama] 任务提交失败: projectId=${id}, ${reason}`);
      update(id, item => ({ ...item, messages: item.messages.map(turn => turn.id === message.id
        ? { ...turn, error: reason } : turn) }));
    } finally {
      setLocalBusy(false);
      submitting.current = false;
    }
  }

  function select(id: string) {
    setPollIssue("");
    setProjectId(id);
  }

  function createRemake(title: string, preferences: DramaPreferences, references: readonly CreateReference[], model?: CreateModelOption) {
    const id = crypto.randomUUID();
    const video = model ? dramaModelKey(model) : preferences.modelKey;
    setProjects(current => [{ id, title, mode: "restyle", preferences: { ...preferences, episodes: references.length }, references, docs: {}, messages: [], versions: [],
      updatedAt: Date.now(), remake: { episodes: remakeEpisodes(references), locked: false },
      ...(video ? { productionModels: { video } } : {}),
    }, ...current]);
    setProjectId(id);
  }

  return { projects, project, select, update, submit, createRemake, pending,
    canCancelUpstream: pending?.taskId != null && pending.taskId === cancelableTaskId,
    busy: localBusy || !!pending, syncIssue, pollIssue };
}
