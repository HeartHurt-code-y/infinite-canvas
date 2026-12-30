import { useMemo, type Ref } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { ErrorAlert } from "../../components/ErrorAlert";
import { useCanvasStore } from "../canvas/canvasStore";
import { DIRECTOR_NODE_LABELS, directorNodeKey, type DirectorRunPreview, type DirectorTurn } from "./tvDirector";

const toolLabels = {
  context: "整理画布与参考素材", skill: "读取 Skill 与附件", plan: "请求模型生成方案",
  canvas: "写入画布节点", media: "提交、查询与保存媒体",
};
const toolStatuses = { running: "执行中", complete: "已完成", paused: "已暂停", failed: "失败" };

export function TvDirectorToolSteps({ turn, active, mediaActive }: {
  readonly turn: DirectorTurn;
  readonly active: boolean;
  readonly mediaActive: boolean;
}) {
  const steps = turn.toolSteps;
  if (!steps?.length) return null;
  const running = steps.find(step => step.status === "running");
  const live = running && (running.id === "media" ? mediaActive : active);
  return <details className="tv-director__tool-steps" open={live || undefined}>
    <summary><strong>工具执行</strong><span role="status">{running ? (live ? toolLabels[running.id] : "待核对")
      : `${steps.filter(step => step.status === "complete").length}/${steps.length} 已完成`}</span></summary>
    <ol>
      {steps.map(step => {
        const unresolved = step.status === "running" && (step.id === "media" ? !mediaActive : !active);
        return <li key={step.id} data-state={unresolved ? "paused" : step.status}>
          <span>{toolLabels[step.id]}{step.detail ? <small>{step.detail}</small> : null}</span>
          <small>{unresolved ? "待核对" : toolStatuses[step.status]}</small>
        </li>;
      })}
    </ol>
  </details>;
}

export function TvDirectorExecution({ turn, runIds, describeRun, canRun, running, anotherRunning, progress, confirmationRef,
  onRun, onPause, onDefer }: {
  readonly turn: DirectorTurn;
  readonly runIds: readonly string[];
  readonly describeRun: (turn: DirectorTurn, id: string) => DirectorRunPreview;
  readonly canRun: boolean;
  readonly running: boolean;
  readonly anotherRunning: boolean;
  readonly progress: string;
  readonly confirmationRef?: Ref<HTMLDivElement> | undefined;
  readonly onRun: (previews: readonly DirectorRunPreview[]) => void;
  readonly onPause: () => void;
  readonly onDefer: (deferred: boolean) => void;
}) {
  const store = useCanvasStore();
  const keys = new Set(runIds.filter(id => !turn.jobs?.some(job => job.draftId === id && job.status !== "ready"))
    .map(id => directorNodeKey(turn, id)));
  const configurations = useStore(store, useShallow(state => [...keys].flatMap(key => {
    const entry = state.nodesById[key];
    return [entry?.type === "gen" ? entry.data.config : undefined, ...state.assetEdges.filter(edge => edge.toKey === key)];
  })));
  const previews = useMemo(() => runIds.map(id => describeRun(turn, id)), [turn, runIds, describeRun, configurations]);
  if (!runIds.length) return null;
  const jobs = new Map(turn.jobs?.map(job => [job.draftId, job]));
  const saved = runIds.filter(id => jobs.get(id)?.status === "complete").length;
  const complete = saved === runIds.length;
  const recorded = runIds.some(id => jobs.get(id)?.status === "recorded");
  const blocked = previews.some(preview => preview.issue && (!jobs.has(preview.draftId) || jobs.get(preview.draftId)?.status === "ready"));
  const status = running ? "执行中" : complete ? "已完成" : !canRun ? "等待画布节点" :
    turn.mediaDeferred ? "已暂缓" : recorded ? "待核对" : "待确认";

  return <div ref={confirmationRef} className="tv-director__execution" data-status={status} aria-label="媒体生成状态">
    <div className="tv-director__execution-status" role="status">
      <strong>{status}</strong>
      <span>{running ? progress : `已保存 ${saved}/${runIds.length}`}</span>
    </div>
    <ul>
      {runIds.map(id => {
        const job = jobs.get(id);
        const preview = previews.find(item => item.draftId === id);
        const details = job?.details ?? preview?.details;
        const name = preview?.name ?? turn.plan?.nodes.find(node => node.id === id)?.name ?? turn.sourceNames?.[id] ?? "画布节点";
        return <li key={id} className="tv-director__request-line">
          <div><strong>{name}</strong><small>{job?.status === "complete" ? "已保存" :
            job?.status === "recorded" ? (running ? "核对与等待结果" : "待核对任务") : running ? "排队执行" : "等待生成"}</small></div>
          {details ? <>
            <span>{DIRECTOR_NODE_LABELS[details.kind]} · {details.quantity} · {details.providerName} · {details.modelName}</span>
            {details.parameters.length ? <dl>{details.parameters.map(parameter => <div key={parameter.label}>
              <dt>{parameter.label}</dt><dd>{parameter.value}</dd>
            </div>)}</dl> : null}
          </> : null}
          {preview?.issue && (!job || job.status === "ready") ? <small className="tv-director__request-issue">{preview.issue}</small> : null}
        </li>;
      })}
    </ul>
    {turn.mediaError ? <ErrorAlert error={turn.mediaError} detailsText={turn.mediaErrorDetails} label="生成方案"
      hint="可展开完整报错查看真实原因；若确认未出图，请在画布节点手动重试或切换模型，完成后再点「核对任务并继续」。" /> : null}
    {running ? <button type="button" onClick={onPause}>暂停后续提交</button> : canRun && !complete ? (
      turn.mediaDeferred ? <button type="button" onClick={() => onDefer(false)}>查看待确认任务</button> : <>
        <p>{recorded ? "将核对已提交的任务，再按顺序处理剩余节点。" : `确认后将提交 ${runIds.length} 项媒体任务。`}新的生成任务可能扣费。</p>
        <div className="tv-director__plan-actions">
          <button type="button" className="tv-director__confirm-media" disabled={anotherRunning || blocked}
            onClick={() => onRun(previews)}>{recorded ? "核对任务并继续" : "确认生成"}</button>
          <button type="button" onClick={() => onDefer(true)}>稍后处理</button>
        </div>
      </>
    ) : null}
  </div>;
}
