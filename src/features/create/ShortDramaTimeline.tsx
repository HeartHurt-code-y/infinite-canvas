import { useEffect, useMemo, useState } from "react";
import { sendCreateToolResultToCanvas } from "../../lib/createToolCanvasBridge";
import { clipJobActive, clipRenderClient, type ClipAgentModelChoice, type ClipAgentModels, type ClipEdit, type ClipRenderJob, type ClipTimelineSettings } from "../../lib/videoClipEditing";
import { VideoClipTimeline } from "../workspace/VideoClipTimeline";
import type { TimelineAddon } from "../workspace/ClipGeneratedAudio";
import type { VideoClipParams } from "../workspace/videoClipModes";
import type { VideoClipInput } from "../workspace/workspaceModel";
import type { CreateModelOption } from "./useCreateSession";

const exportToCanvas = (path: string) => sendCreateToolResultToCanvas({ kind: "media", path });

export interface DramaTimelineDraft {
  clips?: readonly ClipEdit[];
  settings?: ClipTimelineSettings;
  params?: VideoClipParams;
  models?: ClipAgentModels;
}

export function ShortDramaTimeline({ canvasId, episode, name, ratio, inputs, models, saved, startWithSubtitle, onSave, onUseCompleted, onClose, timelineAddon }: {
  canvasId: string;
  episode: number;
  name: string;
  ratio: string;
  inputs: readonly VideoClipInput[];
  models: readonly CreateModelOption[];
  saved: DramaTimelineDraft | undefined;
  startWithSubtitle?: boolean;
  onSave: (apply: (previous: DramaTimelineDraft) => DramaTimelineDraft) => void;
  onUseCompleted: (job: ClipRenderJob) => void;
  onClose: () => void;
  timelineAddon?: TimelineAddon | undefined;
}) {
  const sourceNodeId = `timeline-${episode}`;
  const [jobs, setJobs] = useState<ClipRenderJob[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [failure, setFailure] = useState<unknown>();
  const options = useMemo(() => {
    const choices = (operation: "text_generation" | "video_generation" | "speech_generation") => models
      .filter(item => item.operations.includes(operation)).map(item => ({ providerId: item.providerConnectionId,
        modelDefinitionId: item.modelDefinitionId, label: `${item.displayName} · ${item.providerName}` }));
    return { text: choices("text_generation"), video: choices("video_generation"), speech: choices("speech_generation") };
  }, [models]);
  const blank = { providerId: "", modelDefinitionId: "" };
  const selected = saved?.models ?? { text: options.text[0] ?? blank, video: options.video[0] ?? blank, speech: options.speech[0] ?? blank };
  const audioModels = models.filter(model => model.operations.includes("text_generation") &&
    /(?:^|\/)gemini-(?:2\.[05]|3(?:\.[0-9]+)?)-(?:flash|pro)/i.test(model.remoteModelId) && !/image|tts|live/i.test(model.remoteModelId));
  const recognizer = audioModels.find(model => model.modelDefinitionId === selected.text.modelDefinitionId &&
    model.providerConnectionId === selected.text.providerId) ?? audioModels[0];
  const params = saved?.params ?? { aspectRatio: ratio || "16:9", durationSeconds: 0, resolution: "720P" };

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function read() {
      try {
        const records = (await clipRenderClient.list(canvasId)).filter(job => job.sourceNodeId === sourceNodeId);
        if (!active) return;
        setJobs(records);
        setFailure(undefined);
        if (!records.some(clipJobActive)) return;
      } catch (error) {
        if (active) setFailure(error);
      }
      if (active) timer = window.setTimeout(() => void read(), 1800);
    }
    void read();
    return () => { active = false; window.clearTimeout(timer); };
  }, [canvasId, sourceNodeId, refresh]);

  async function render(clips: readonly ClipEdit[], intelligent: boolean, settings: ClipTimelineSettings, instructions: string, exportParams?: VideoClipParams) {
    if (intelligent && !instructions.trim()) throw new Error("请先填写本次改剪要求。");
    if (intelligent && !options.text.some(item => item.providerId === selected.text.providerId &&
      item.modelDefinitionId === selected.text.modelDefinitionId)) throw new Error("请先选择可用的规划模型。");
    const requestId = crypto.randomUUID();
    const job = await clipRenderClient.start({ requestId, canvasId, sourceNodeId, name, clips, params: exportParams ?? params,
      settings: { ...settings, localOnly: !intelligent }, planner: intelligent ? {
        clientTaskId: requestId, canvasId, sourceNodeId, operation: "text_generation", providerConnectionId: selected.text.providerId,
        modelDefinitionId: selected.text.modelDefinitionId, prompt: [{ kind: "text", text: instructions.trim() }], parameters: {}, generationCount: 1,
      } : null });
    setJobs(current => [job, ...current.filter(item => item.id !== job.id)]);
    setRefresh(value => value + 1);
    return job.id;
  }

  function changeModel(kind: keyof ClipAgentModels, value: ClipAgentModelChoice) {
    onSave(previous => ({ ...previous, models: { ...selected, ...previous.models, [kind]: value } }));
  }

  return <VideoClipTimeline name={name} inputs={inputs} params={params} saved={saved?.clips} savedSettings={saved?.settings}
    startWithSubtitle={startWithSubtitle} timelineAddon={timelineAddon} subtitleRecognizer={recognizer ? { canvasId, sourceNodeId: `${sourceNodeId}-captions`,
      providerConnectionId: recognizer.providerConnectionId, providerName: recognizer.providerName,
      modelDefinitionId: recognizer.modelDefinitionId } : undefined}
    jobs={jobs} readError={failure} models={selected} modelOptions={options} autoStart={false} onClose={onClose}
    onCanvasExport={exportToCanvas} onUseCompleted={onUseCompleted}
    onRefresh={() => setRefresh(value => value + 1)} onModelChange={changeModel}
    onImportParams={value => onSave(previous => ({ ...previous, params: value }))}
    onSave={(clips, settings) => onSave(previous => ({ ...previous, clips, settings }))} onRender={render}
    onCancelJob={async id => { await clipRenderClient.cancel(id); setRefresh(value => value + 1); }}
    onResumeJob={async id => { await clipRenderClient.resume(id); setRefresh(value => value + 1); }} />;
}
