import { useEffect, useRef, useState } from "react";
import * as v from "valibot";
import { backendErrorMessage, generationClient, textGenerationClient } from "../../lib/backend";
import { invokeDesktop, invokeDesktopVoid } from "../../lib/ipc";
import { isLiveStatus } from "./createModel";
import {
  buildMotionPrompt, emptyMotionStore, parseMotionScene, readMotionStore, saveMotionStore, templateMotionScene,
  type MotionProject, type MotionRevision, type MotionScene, type MotionStore,
} from "./createMotionModel";
import { referenceTargetOf, type CreateModelOption } from "./useCreateSession";

const planningCanvasId = "create-motion-planning";
const receiptSchema = v.object({
  id: v.string(),
  status: v.picklist(["queued", "rendering", "succeeded", "failed", "cancelled", "interrupted"]),
  progress: v.number(),
  outputPath: v.nullable(v.string()),
  error: v.nullable(v.unknown()),
});
type MotionReceipt = v.InferOutput<typeof receiptSchema>;

type MotionParameters = Pick<MotionRevision, "prompt" | "ratio" | "durationSeconds" | "quality" | "style" | "references" | "soundtrack">;
export type MotionRunState = {
  readonly id: string;
  readonly message: string;
  readonly progress: number;
};
interface MotionJobHandle { id: string; stopped: boolean }

// A render started by an earlier mount can finish writing after navigation.
let storeWrites = Promise.resolve();
function updateStore(update: (current: MotionStore) => MotionStore): Promise<MotionStore> {
  const operation = storeWrites.then(async () => {
    const store = update(await readMotionStore());
    await saveMotionStore(store);
    return store;
  });
  storeWrites = operation.then(() => undefined, () => undefined);
  return operation;
}

async function plannerId(revision: MotionRevision): Promise<string | undefined> {
  if (revision.plannerId) return revision.plannerId;
  const page = await generationClient.list({ canvasId: planningCanvasId, sourceNodeId: revision.id, limit: 1 });
  return page.items[0]?.id;
}

function startRender(revision: MotionRevision, scene: MotionScene): Promise<MotionReceipt> {
  return invokeDesktop("start_create_motion_render", receiptSchema, { command: {
    id: revision.id, aspectRatio: revision.ratio, durationSeconds: revision.durationSeconds, scene,
    references: revision.references.map(referenceTargetOf), soundtrack: revision.soundtrack,
  } });
}

async function plannerScene(revision: MotionRevision, taskId: string) {
  const task = await generationClient.getProgress(taskId);
  if (isLiveStatus(task.summary.status)) return null;
  if (task.summary.status !== "succeeded") {
    if (task.finalError != null) throw task.finalError;
    throw new Error("动效场景规划未完成。");
  }
  const text = task.textOutput?.optimizedPrompt ?? task.textOutput?.rawModelOutput;
  if (!text?.trim()) throw new Error("文本模型未返回动效场景。");
  return parseMotionScene(text, revision.references);
}

export function useCreateMotion() {
  const [store, setStore] = useState(emptyMotionStore);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<unknown>();
  const [run, setRun] = useState<MotionRunState | null>(null);
  const [receipts, setReceipts] = useState<Readonly<Record<string, MotionReceipt | null>>>({});
  const [version, wake] = useState(0);
  const jobs = useRef<MotionJobHandle | null>(null);
  const project = store.projects.find(item => item.id === store.active) ?? null;

  useEffect(() => {
    let current = true;
    void storeWrites.then(readMotionStore).then(value => {
      if (!current) return;
      setStore(value);
      setReady(true);
    }).catch(failure => { if (current) setError(failure); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!project) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const updates = await Promise.all(project.revisions.filter(item => item.scene).map(async item => [
          item.id,
          await invokeDesktop("get_create_motion_render", v.nullable(receiptSchema), { id: item.id }),
        ] as const));
        if (!current) return;
        setReceipts(previous => ({ ...previous, ...Object.fromEntries(updates) }));
        if (updates.some(([, item]) => item?.status === "queued" || item?.status === "rendering")) {
          timer = setTimeout(() => void refresh(), 800);
        }
      } catch (failure) { if (current) setError(failure); }
    };
    void refresh();
    return () => { current = false; clearTimeout(timer); };
  }, [project, version]);

  async function commit(update: (current: MotionStore) => MotionStore) {
    const result = await updateStore(update);
    setStore(result);
    return result;
  }

  async function patchRevision(projectId: string, id: string, patch: Partial<MotionRevision>) {
    await commit(previous => ({
      ...previous,
      projects: previous.projects.map(item => item.id !== projectId ? item : {
        ...item, revisions: item.revisions.map(revision => revision.id === id ? { ...revision, ...patch } : revision),
      }),
    }));
  }

  async function selectProject(id: string | null) {
    setError(null);
    try { await commit(previous => ({ ...previous, active: id })); }
    catch (failure) { setError(failure); }
  }

  async function render(projectId: string, revision: MotionRevision, scene: MotionScene) {
    await patchRevision(projectId, revision.id, { scene, error: null });
    if (jobs.current?.id === revision.id && jobs.current.stopped) return;
    const result = await startRender(revision, scene);
    if (jobs.current?.id === revision.id && jobs.current.stopped) {
      await invokeDesktopVoid("cancel_create_motion_render", { id: revision.id });
    }
    setReceipts(previous => ({ ...previous, [revision.id]: result }));
    wake(previous => previous + 1);
  }

  async function generate(parameters: MotionParameters, model: CreateModelOption | null, previous: MotionScene | null) {
    if (!ready || jobs.current) return;
    const references = parameters.references.map(({ previewUrl: _preview, ...reference }) => reference);
    const revision: MotionRevision = {
      ...parameters, references, id: crypto.randomUUID(), scene: null, plannerId: null, error: null,
      createdAt: Date.now(),
      ...(model ? { planningModel: { providerId: model.providerConnectionId, definitionId: model.modelDefinitionId } } : {}),
    };
    const title = (parameters.prompt.trim() || parameters.style || "动效工程").replace(/\s+/gu, " ");
    const owner: MotionProject = project ?? { id: crypto.randomUUID(), title: Array.from(title).slice(0, 28).join(""), revisions: [] };
    const active: MotionJobHandle = { id: revision.id, stopped: false };
    jobs.current = active;
    setError(null);
    setRun({ id: revision.id, message: model ? "正在规划场景" : "正在准备图层", progress: 0 });
    let saved = false;
    try {
      await commit(current => ({
        active: owner.id,
        projects: current.projects.some(item => item.id === owner.id)
          ? current.projects.map(item => item.id === owner.id ? { ...item, revisions: [...item.revisions, revision] } : item)
          : [{ ...owner, revisions: [revision] }, ...current.projects],
      }));
      saved = true;
      if (active.stopped) return;
      if (!model) {
        await render(owner.id, revision, templateMotionScene(revision.style, references));
        return;
      }
      const taskId = await textGenerationClient.start({
        canvasId: planningCanvasId, sourceNodeId: revision.id,
        providerConnectionId: model.providerConnectionId, modelDefinitionId: model.modelDefinitionId,
        userPrompt: buildMotionPrompt(revision, previous),
        referenceInputs: references.map(item => ({ target: referenceTargetOf(item), displayName: item.name })),
      });
      await patchRevision(owner.id, revision.id, { plannerId: taskId });
      const deadline = Date.now() + 10 * 60_000;
      while (!active.stopped && Date.now() < deadline) {
        const scene = await plannerScene(revision, taskId);
        if (active.stopped) break;
        if (scene) {
          setRun({ id: revision.id, message: "正在提交本地渲染", progress: 0 });
          await render(owner.id, revision, scene);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 1400));
      }
      if (active.stopped) await generationClient.cancel(taskId).catch(() => undefined);
      else throw new Error("等待文本规划已超时。可通过本条版本查询原任务并继续渲染。");
    } catch (failure) {
      if (saved) await patchRevision(owner.id, revision.id, { error: backendErrorMessage(failure) }).catch(() => undefined);
      setError(failure);
    } finally {
      jobs.current = null;
      setRun(null);
    }
  }

  async function continueRender(revision: MotionRevision) {
    if (!project || jobs.current) return;
    const active: MotionJobHandle = { id: revision.id, stopped: false };
    jobs.current = active;
    setError(null);
    setRun({ id: revision.id, message: "正在核对原任务", progress: 0 });
    try {
      let scene = revision.scene;
      if (!scene) {
        const id = await plannerId(revision);
        if (!id) throw new Error("该版本没有收到规划任务回执。请核对生成记录后重新提交。");
        scene = await plannerScene(revision, id);
        if (!scene) throw new Error("原规划任务仍在执行，请稍后查询。");
      }
      if (!active.stopped) await render(project.id, revision, scene);
    } catch (failure) { setError(failure); }
    finally { jobs.current = null; setRun(null); }
  }

  async function stop(id: string) {
    const active = jobs.current;
    try {
      if (active?.id === id) {
        active.stopped = true;
      }
      await invokeDesktopVoid("cancel_create_motion_render", { id });
      wake(previous => previous + 1);
    } catch (failure) { setError(failure); }
  }

  return { store, project, ready, error, receipts, run, selectProject, generate, continueRender, stop };
}
