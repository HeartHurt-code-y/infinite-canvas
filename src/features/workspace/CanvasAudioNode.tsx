import { useRef, useState } from "react";
import { AudioLines } from "lucide-react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { backendErrorMessage, toMediaSrc, type GenerationTaskSummary, type ProviderCatalogEntry } from "../../lib/backend";
import { toMediaProxyUrl } from "../../lib/mediaProxy";
import type { PromptContentEditorSession, PromptContentModule } from "../../lib/promptContent";
import { toast } from "../../lib/toast";
import { artifactFileName, validateArtifactName } from "./artifactNames";
import { saveAudioVoice } from "./CanvasAudioLibrary";
import { CanvasAudioStudioEditor } from "./CanvasAudioStudioEditor";
import { canSaveAsAudioVoice } from "./audioStudio";
import { exportArtifactToDesktop } from "./desktopActions";
import { CanvasAudioResultEdit } from "./CanvasAudioResultEdit";
import { CanvasVideoNodeHistory } from "./CanvasVideoNodeHistory";
import type { CanvasInlineFeatureRequest } from "./canvasFeatureCatalog";
import { CanvasNodeTitle, MediaNodeTaskStatus, generationTaskNeedsAttention, nodeStatusTasks } from "./VideoGenerationNode";
import type { AudioNodeConfig, ConnectedAssetInput, GenNodeData, MentionCandidate, OutputNodeData } from "./workspaceModel";
import "./CanvasAudioNode.css";

export interface CanvasAudioNodeProps {
  readonly featureRequest?: CanvasInlineFeatureRequest | undefined;
  readonly node: Extract<GenNodeData, { kind: "audio" }>;
  readonly selected: boolean;
  readonly starting: boolean;
  readonly startError: string | null;
  readonly activeTask: GenerationTaskSummary | null;
  readonly latestTask?: GenerationTaskSummary | null | undefined;
  readonly tasks: readonly GenerationTaskSummary[];
  readonly onOpenTask: (taskId: string) => void;
  readonly connectedInputs: readonly ConnectedAssetInput[];
  readonly mentionCandidates: readonly MentionCandidate[];
  readonly aliveCanvasNodeKeys?: ReadonlySet<string> | undefined;
  readonly registerPromptInput: (
    nodeKey: string,
    session: PromptContentEditorSession | null,
  ) => void;
  readonly providerCatalog: readonly ProviderCatalogEntry[];
  readonly onSelect: (key: string) => void;
  readonly onStartGeneration: (key: string) => void;
  readonly onAudioConfigChange: (key: string, config: AudioNodeConfig) => void;
  /** 「音频生视频」：在右侧建一个视频节点并连入这段音频（不自动发起付费生成）。 */
  readonly onAudioToVideo?: ((nodeKey: string) => void) | undefined;
  /** 「翻译提示词」：把当前正文翻成英文。缺省时按钮置灰并说明原因。 */
  readonly onTranslatePrompt?: ((nodeKey: string) => void) | undefined;
  /** 本节点是否正在做提示词翻译。 */
  readonly translating?: boolean;
  readonly onRename?: ((key: string, name: string) => void) | undefined;
  readonly presentation?: "card" | "editor";
  readonly editorOpen?: boolean;
  readonly onCloseEditor?: (() => void) | undefined;
  readonly promptContents?: PromptContentModule | undefined;
  readonly previewOutput?: OutputNodeData | null | undefined;
  readonly historyOutputs: readonly OutputNodeData[];
}

export function AudioWaveIcon({ className }: { readonly className?: string | undefined }) {
  return (
    <svg
      className={className}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.33"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4.5 13.5v-11a.67.67 0 0 1 1.33 0v11a.67.67 0 1 1-1.33 0m5.67-1.33V3.83a.67.67 0 0 1 1.33 0v8.34a.67.67 0 0 1-1.33 0m-2.84-1.34V5.17a.67.67 0 0 1 1.34 0v5.66a.67.67 0 0 1-1.34 0M1.83 9.5v-3a.67.67 0 0 1 1.34 0v3a.67.67 0 0 1-1.34 0m11 0v-3a.67.67 0 0 1 1.34 0v3a.67.67 0 0 1-1.34 0" />
    </svg>
  );
}

/** 「音频生视频」预设按钮的方框播放图标（14×14）。 */
function AudioToVideoIcon() {
  return (
    <svg
      className="canvas-audio-node__try-icon"
      width="14"
      height="14"
      viewBox="0 0 20 20"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M17.4 0A2.6 2.6 0 0 1 20 2.6v14.8a2.6 2.6 0 0 1-2.6 2.6H2.6A2.6 2.6 0 0 1 0 17.4V2.6A2.6 2.6 0 0 1 2.6 0zM8.53 5.96A1 1 0 0 0 7 6.81v6.39a1 1 0 0 0 1.53.85l5.11-3.19a1 1 0 0 0 0-1.7z" />
    </svg>
  );
}

export function CanvasAudioNode(props: CanvasAudioNodeProps) {
  return props.presentation === "editor"
    ? <CanvasAudioStudioEditor {...props} editorOpen={props.editorOpen ?? props.selected} />
    : <CanvasAudioNodeCard {...props} />;
}

function CanvasAudioNodeCard({
  node, selected, starting, startError, activeTask, latestTask, tasks, onOpenTask, providerCatalog,
  onSelect, onAudioToVideo, onRename, onCloseEditor, previewOutput, historyOutputs, featureRequest,
}: CanvasAudioNodeProps) {
  const statusTasks = nodeStatusTasks(tasks, latestTask);
  const showTaskStatus = starting || activeTask != null || statusTasks.some(generationTaskNeedsAttention);
  const [duration, setDuration] = useState<{ src: string; seconds: number } | null>(null);
  const playerRef = useRef<HTMLAudioElement>(null);
  const [exporting, setExporting] = useState(false);
  const [savingVoice, setSavingVoice] = useState(false);
  const [historyKey, setHistoryKey] = useState<string | null>(null);
  const historical = selected && historyKey ? historyOutputs.find(item => item.key === historyKey && item.key !== previewOutput?.key) : null;
  const historicalRawSrc = historical?.finalPath ? toMediaSrc(historical.finalPath) : historical?.previewSrc;
  const historicalSrc = historicalRawSrc ? toMediaProxyUrl(historicalRawSrc) ?? historicalRawSrc : null;
  const canSaveVoice = canSaveAsAudioVoice(tasks.find(task => task.id === previewOutput?.taskId)?.remoteModelIdSnapshot
    ?? (latestTask?.id === previewOutput?.taskId ? latestTask?.remoteModelIdSnapshot : null));
  const outputSrc = previewOutput?.finalPath
    ? toMediaSrc(previewOutput.finalPath)
    : (previewOutput?.previewSrc ?? null);
  const audioSrc = toMediaProxyUrl(outputSrc);
  const titleText = node.name ?? "音频节点";
  const sourceDuration = audioSrc && duration?.src === audioSrc ? duration.seconds : null;
  const durationSeconds = sourceDuration == null ? null : Math.floor(sourceDuration);
  const download = async () => {
    if (!previewOutput?.finalPath || exporting) return;
    const path = previewOutput.finalPath;
    const name = previewOutput.name?.trim() || "音频";
    setExporting(true);
    try {
      if (await exportArtifactToDesktop(path, artifactFileName(validateArtifactName(name) ? "音频" : name, path))) {
        toast.success("音频已保存");
      }
    } catch (failure) {
      toast.error("下载失败：" + backendErrorMessage(failure));
    } finally {
      setExporting(false);
    }
  };

    return (
      <div
        id={`node-preview-${node.key}`}
        className={`canvas-gen-node canvas-gen-node--audio canvas-node-preview canvas-audio-node${selected ? " is-selected" : ""}${audioSrc ? " has-audio-result" : ""}`}
        data-connection-target={node.key}
        aria-busy={starting || activeTask != null}
        onMouseDown={(event) => {
          if ((event.target as Element).closest("button, input, audio[controls]")) return;
          onSelect(node.key);
        }}
      >
        <div className="canvas-node-toolbar">
          <span className="canvas-node-toolbar__type">
            <AudioWaveIcon className="canvas-node-toolbar__icon" />
            <CanvasNodeTitle
              title={titleText}
              onRename={onRename ? (value) => onRename(node.key, value) : undefined}
            />
          </span>
          {durationSeconds != null ? <span className="canvas-node-toolbar__size">
            {Math.floor(durationSeconds / 60)}:{String(durationSeconds % 60).padStart(2, "0")}
          </span> : null}
        </div>
        <div className="canvas-audio-node__card">
          <CanvasVideoNodeHistory visible={selected} busy={starting || activeTask != null} current={previewOutput}
            media="audio" outputs={historyOutputs} tasks={tasks} selectedKey={historical?.key ?? null}
            onOpenTask={onOpenTask} onSelect={key => { playerRef.current?.pause(); setHistoryKey(key); }} />
          {historicalSrc ? <div className="canvas-audio-node__historical nodrag nopan">
            <span>历史音频</span><audio key={historicalSrc} controls preload="metadata" src={historicalSrc} />
          </div> : audioSrc ? (
            <>
              <audio key={audioSrc} ref={playerRef} hidden preload="metadata" src={audioSrc}
                onLoadedMetadata={event => {
                  const seconds = event.currentTarget.duration;
                  if (Number.isFinite(seconds) && seconds > 0) setDuration({ src: audioSrc, seconds });
                }} />
              <CanvasAudioResultEdit key={`edit:${audioSrc}`} nodeKey={node.key} output={previewOutput ?? null}
                duration={sourceDuration} playerRef={playerRef} providerCatalog={providerCatalog}
                exporting={exporting} onDownload={() => { void download(); }} onOpen={onCloseEditor}
                featureRequest={featureRequest} savingVoice={savingVoice}
                onSaveVoice={previewOutput?.finalPath && canSaveVoice ? () => {
                  const path = previewOutput.finalPath;
                  if (!path || savingVoice) return;
                  setSavingVoice(true);
                  void saveAudioVoice(path, titleText).then(() => toast.success("已保存至我的音色"))
                    .catch(failure => toast.error("保存音色失败：" + backendErrorMessage(failure)))
                    .finally(() => setSavingVoice(false));
                } : undefined} />
            </>
          ) : (
            <div className="canvas-audio-node__empty">
              <AudioLines size={48} className="canvas-audio-node__empty-icon" aria-hidden="true" />
              <div className="canvas-audio-node__try-label">尝试：</div>
              <div className="canvas-audio-node__try-list">
                <button
                  type="button"
                  className="canvas-audio-node__try"
                  disabled={!onAudioToVideo}
                  title={
                    onAudioToVideo
                      ? "选择音频，连入右侧新建的视频节点"
                      : "音频生视频暂不可用"
                  }
                  onClick={(event) => {
                    event.stopPropagation();
                    onAudioToVideo?.(node.key);
                  }}
                >
                  <AudioToVideoIcon />
                  <span>音频生视频</span>
                </button>
              </div>
            </div>
          )}
        </div>
        {startError ? (
          <ErrorAlert
            id={`node-preview-error-${node.key}`}
            error={startError}
            variant="inline"
            hint="打开编辑区查看请求设置；提交回执不明确时请在历史中核对原任务。"
          />
        ) : null}
        {showTaskStatus ? <MediaNodeTaskStatus kind="audio" task={activeTask ?? latestTask ?? null} starting={starting}
          tasks={statusTasks}
          onOpenTask={onOpenTask} /> : null}
      </div>
    );
}
