import { useSyncExternalStore } from "react";
import { notifyAgentCompletion } from "../../lib/agentNotification";
import { backendErrorMessage, frontendLog, generationClient, getAgentAutoGenerateEnabled, loadGenerationModelCatalog, type GenerationOperation, type PromptOptimizationContextEntry } from "../../lib/backend";
import { isSeedance25VideoModel, type ModelParameterValue } from "../../lib/modelCapabilities";
import { agentMediaModels, agentMediaOperation, agentMediaParameterProfile, agentVideoDurationParameter, agentVideoSupportsReferences } from "./createAgentMedia";
import { composeAgentPrompt, type AgentMediaType, type AgentPreferences, type AgentSkill } from "./createAgentModel";
import { AGENT_DRAFT_PREFIX, AGENT_PLAN_PREFIX, AGENT_RECORD_PREFIX, agentMediaSteps, agentPlanningRequest, matchAgentSkill, parseAgentPlan, runAgentTextStep, type CreateAgentMediaStep, type CreateAgentRequest } from "./createAgentPlan";
import { loadAgentSkillResources } from "./createSkillPackages";
import { isLiveStatus } from "./createModel";
import { buildCreateExplicitMedia, buildCreateVideoInputs, buildSubmitParameters, referenceTargetOf, type CreateModelOption, type CreateReference } from "./useCreateSession";

type Run = {
  readonly stage: "matching" | "planning" | "reviewing" | "awaiting-confirmation" | "generating" | "failed";
  readonly error?: unknown;
  readonly taskId?: string;
  readonly step?: { readonly index: number; readonly total: number };
  readonly approval?: CreateAgentMediaApproval;
};
const states = new Map<string, Run>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(canvasId: string, run: Run | null) {
  if (run) states.set(canvasId, run);
  else states.delete(canvasId);
  for (const listener of listeners) listener();
}

export function useCreateAgentExecution(canvasId: string) {
  return useSyncExternalStore(subscribe, () => states.get(canvasId) ?? null, () => null);
}

type MediaSubmission = {
  readonly model: CreateModelOption;
  readonly operation: GenerationOperation;
  readonly parameters: Readonly<Record<string, ModelParameterValue>>;
};

type AgentMediaJob = {
  readonly step: CreateAgentMediaStep;
  readonly media: MediaSubmission;
  readonly originals: readonly CreateReference[];
  readonly usesPrevious: boolean;
  readonly clientTaskId: string;
};

export type CreateAgentMediaApproval = {
  readonly turnId: string;
  readonly workflow: boolean;
  readonly jobs: readonly AgentMediaJob[];
};

function selectMedia(type: AgentMediaType, models: readonly CreateModelOption[], preferences: AgentPreferences,
  references: readonly Pick<CreateReference, "mediaType">[], durationSeconds?: number): MediaSubmission | null {
  const scopedReferences = type === "video" ? references : references.filter(item => item.mediaType === "image");
  const operation = agentMediaOperation(type, scopedReferences.length > 0);
  const settings = preferences[type];
  for (const model of agentMediaModels(models, operation, settings.modelKey)) {
    if (type === "video" && !agentVideoSupportsReferences(model, scopedReferences)) continue;
    const profile = agentMediaParameterProfile(model, operation);
    const presets = profile.presetParameters(settings);
    if (!presets) continue;
    const parameters = { ...settings.parameters[operation], ...presets };
    if (type === "video" && durationSeconds !== undefined) {
      const duration = agentVideoDurationParameter(profile.capabilities, durationSeconds);
      if (!duration || parameters["omni_reference_task_type"] === "edit") continue;
      parameters[duration.key] = duration.value;
    }
    const submitted = buildSubmitParameters(profile.capabilities, parameters, scopedReferences.length > 0);
    if (type === "video" && durationSeconds !== undefined && isSeedance25VideoModel(model.remoteModelId)) {
      // The official API gives frames precedence over an explicit duration.
      delete submitted["frames"];
    }
    return { model, operation, parameters: submitted };
  }
  return null;
}

async function waitForAgentArtifact(taskId: string, type: AgentMediaType): Promise<CreateReference | null> {
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    const progress = await generationClient.getProgress(taskId);
    const { status, queryHealth } = progress.summary;
    if (status === "cancelled") return null;
    if (status === "succeeded") {
      const result = progress.results.find(item => item.mediaType === type && item.saveStatus === "succeeded" && item.finalPath);
      if (result) return { kind: "local_result", mediaType: type, generationTaskId: taskId,
        resultIndex: result.resultIndex, name: type === "image" ? "上一步生成的图片" : "上一步生成的视频" };
      if (!progress.results.some(item => item.saveStatus === "pending" || item.saveStatus === "writing")) {
        const saveError = progress.results.find(item => item.error)?.error;
        if (saveError != null) throw saveError;
        throw new Error("生成产物未能保存。");
      }
    } else if (!isLiveStatus(status) || queryHealth === "degraded") {
      if (progress.finalError != null) throw progress.finalError;
      throw new Error("生成任务未完成，请在任务记录中检查。");
    }
    await new Promise(resolve => window.setTimeout(resolve, 1500));
  }
  throw new Error("当前步骤仍在运行，可在任务记录中查看进度。");
}

type SkillSelection =
  | { readonly kind: "manual"; readonly skill: AgentSkill; readonly offset: number }
  | { readonly kind: "auto"; readonly catalog: readonly AgentSkill[] };

export async function executeCreateAgent({ canvasId, request: initialRequest, references: userReferences, skillSelection,
  preferences, planner, models, history, onAccepted }: {
  readonly canvasId: string;
  readonly request: CreateAgentRequest;
  readonly references: readonly CreateReference[];
  readonly skillSelection: SkillSelection | null;
  readonly preferences: AgentPreferences;
  readonly planner: CreateModelOption;
  readonly models: readonly CreateModelOption[];
  readonly history: readonly PromptOptimizationContextEntry[];
  readonly onAccepted: () => void;
}) {
  const previous = states.get(canvasId);
  if (previous && previous.stage !== "failed") return;
  publish(canvasId, { stage: skillSelection?.kind === "auto" ? "matching" : "planning" });
  const id = crypto.randomUUID();
  frontendLog(
    "info",
    `[create-agent] 开始规划: turnId=${id}, canvasId=${canvasId}, deep=${preferences.deep}, refs=${userReferences.length}`,
  );
  try {
    let request = { ...initialRequest, preferences };
    let references = userReferences;
    if (skillSelection) {
      const skill = skillSelection.kind === "manual" ? skillSelection.skill : await matchAgentSkill({
        canvasId: "create-agent-skills", sourceNodeId: `skill:match:${id}`,
        providerConnectionId: planner.providerConnectionId, modelDefinitionId: planner.modelDefinitionId,
        contextHistory: history.slice(-4),
      }, JSON.stringify({ request: request.input, references: references.map(item => ({ name: item.name, type: item.mediaType })) }),
      skillSelection.catalog);
      if (skill) {
        const instructions = skill.instructions ?? skill.description;
        const resources = skill.packageId ? await loadAgentSkillResources(skill.packageId, request.input, instructions, skill.id) : null;
        if (resources) {
          references = [...references, ...resources.media.filter(resource => !userReferences.some(item => item.path === resource.path))];
        }
        request = {
          ...request,
          input: [composeAgentPrompt({ prompt: request.input, skill, subjects: [] }), resources?.context].filter(Boolean).join("\n"),
          skill: skillSelection.kind === "manual"
            ? { id: skill.id, name: skill.name, mode: "manual", offset: skillSelection.offset }
            : { id: skill.id, name: skill.name, mode: "auto" },
          ...(resources?.files.length ? { skillFiles: resources.files } : {}),
          userReferenceCount: userReferences.length,
        };
      }
      publish(canvasId, { stage: "planning" });
    }
    if (!request.input) request = { ...request, input: "根据当前参考素材进行创作。" };
    const image = selectMedia("image", models, preferences, references);
    const video = selectMedia("video", models, preferences, references);
    const allowed = ["text", ...(image ? ["image"] : []), ...(video ? ["video"] : [])];
    const mediaSkills = (["image", "video"] as const).filter(type =>
      (type === "image" ? image : video) || selectMedia(type, models, preferences, []));
    if (mediaSkills.length) allowed.push("workflow");
    request = { ...request, mediaSkills };
    const common = {
      canvasId, providerConnectionId: planner.providerConnectionId, modelDefinitionId: planner.modelDefinitionId,
      contextHistory: [...history], referenceInputs: references.map(item => ({ target: referenceTargetOf(item), displayName: item.name })),
    };
    const draft = await runAgentTextStep({ ...common, sourceNodeId: `${preferences.deep ? AGENT_DRAFT_PREFIX : AGENT_PLAN_PREFIX}${id}`,
      userPrompt: agentPlanningRequest(request, allowed) }, undefined, taskId => {
      publish(canvasId, { stage: "planning", taskId });
      onAccepted();
    }).then(parseAgentPlan);
    let plan = draft;
    if (preferences.deep) {
      publish(canvasId, { stage: "reviewing" });
      plan = await runAgentTextStep({ ...common, sourceNodeId: `${AGENT_PLAN_PREFIX}${id}`,
        userPrompt: agentPlanningRequest(request, allowed, draft) }, undefined, taskId =>
        publish(canvasId, { stage: "reviewing", taskId })).then(parseAgentPlan);
    }
    const steps = agentMediaSteps(plan, initialRequest.prompt);
    if (!steps.length) {
      publish(canvasId, null);
      notifyAgentCompletion("创作Agent回复已完成。");
      return;
    }
    const jobs = steps.map((step, index) => {
      const previousType = steps[index - 1]?.type;
      const usesPrevious = step.input === "previous" || step.input === "first_frame";
      if (usesPrevious && (!previousType || step.type === "image" && previousType !== "image" ||
        step.input === "first_frame" && (step.type !== "video" || previousType !== "image"))) {
        throw new Error(`第 ${index + 1} 步无法使用上一步的产物。`);
      }
      const originals = step.input === "request"
        ? references.filter(item => step.type === "video" || item.mediaType === "image") : [];
      const media = selectMedia(step.type, models, preferences,
        usesPrevious && previousType ? [{ mediaType: previousType }] : originals, step.durationSeconds);
      if (!media && step.type === "video" && step.durationSeconds !== undefined) {
        throw new Error(`第 ${index + 1} 步没有适合当前任务且支持 ${step.durationSeconds} 秒的视频模型，请检查创作设置。`);
      }
      if (!media) throw new Error(`第 ${index + 1} 步没有匹配的${step.type === "image" ? "图片" : "视频"}模型，请检查创作设置。`);
      return { step, media, originals, usesPrevious, clientTaskId: crypto.randomUUID() };
    });
    const approval: CreateAgentMediaApproval = { turnId: id, workflow: plan.type === "workflow", jobs };
    publish(canvasId, {
      stage: "awaiting-confirmation",
      approval,
    });
    if (getAgentAutoGenerateEnabled()) {
      await confirmCreateAgentMedia(canvasId, approval);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      frontendLog("info", `[create-agent] 规划已取消: turnId=${id}`);
      publish(canvasId, null);
    } else {
      frontendLog("error", `[create-agent] 规划失败: turnId=${id}, ${backendErrorMessage(error)}`);
      publish(canvasId, { stage: "failed", error });
    }
  }
}

export function discardCreateAgentMedia(canvasId: string, approval: CreateAgentMediaApproval) {
  if (states.get(canvasId)?.approval === approval) publish(canvasId, null);
}

export async function confirmCreateAgentMedia(canvasId: string, approval: CreateAgentMediaApproval) {
  if (states.get(canvasId)?.approval !== approval) return;
  const { jobs, turnId, workflow } = approval;
  frontendLog("info", `[create-agent] 开始执行媒体步骤: turnId=${turnId}, steps=${jobs.length}, workflow=${workflow}`);
  publish(canvasId, { stage: "generating", step: { index: 1, total: jobs.length } });
  try {
    let artifact: CreateReference | null = null;
    let completed = true;
    for (const [index, job] of jobs.entries()) {
      const { step, media, originals, usesPrevious, clientTaskId } = job;
      const catalog = await loadGenerationModelCatalog();
      if (!catalog.some(model => model.providerConnectionId === media.model.providerConnectionId &&
        model.modelDefinitionId === media.model.modelDefinitionId && model.remoteModelId === media.model.remoteModelId &&
        model.operations.includes(media.operation))) {
        throw new Error(`第 ${index + 1} 步的渠道或模型已经变化，请重新规划并确认。`);
      }
      const stage = { index: index + 1, total: jobs.length };
      publish(canvasId, { stage: "generating", step: stage });
      const sourceNodeId = `${AGENT_RECORD_PREFIX}${turnId}${workflow ? `:step:${index + 1}` : ""}`;
      const referencesForStep = usesPrevious && artifact
        ? [{ ...artifact, ...(step.input === "first_frame" ? { role: "first_frame" } : {}) }] : originals;
      const inputs = media.operation === "video_generation" ? buildCreateVideoInputs(media.model, referencesForStep)
        : { explicitMedia: buildCreateExplicitMedia(referencesForStep) };
      const taskId = await generationClient.start({
        clientTaskId, canvasId, sourceNodeId, operation: media.operation,
        providerConnectionId: media.model.providerConnectionId, modelDefinitionId: media.model.modelDefinitionId,
        parameters: media.parameters, prompt: [{ kind: "text", text: step.prompt }], ...inputs,
      }).catch(async (failure: unknown) => {
        const existing = await generationClient.getProgress(clientTaskId).catch(() => null);
        if (existing?.summary.sourceNodeId === sourceNodeId) return existing.summary.id;
        throw failure;
      });
      publish(canvasId, { stage: "generating", step: stage, taskId });
      artifact = await waitForAgentArtifact(taskId, step.type);
      if (!artifact) {
        completed = false;
        break;
      }
    }
    publish(canvasId, null);
    if (completed) notifyAgentCompletion("创作Agent生成任务已完成。");
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      frontendLog("info", `[create-agent] 媒体执行已取消: turnId=${turnId}`);
      publish(canvasId, null);
    } else {
      frontendLog("error", `[create-agent] 媒体执行失败: turnId=${turnId}, ${backendErrorMessage(error)}`);
      publish(canvasId, { stage: "failed", error });
    }
  }
}
