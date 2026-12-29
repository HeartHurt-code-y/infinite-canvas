import { useContext, useEffect, useRef, useState, type PointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import * as v from "valibot";
import { ErrorAlert } from "../../components/ErrorAlert";
import { generationClient, loadProviderCatalog, pickLocalMediaFiles, subscribeProviderCatalogChanged, toMediaSrc, type PromptSegment, type StartGenerationCommand } from "../../lib/backend";
import { invokeDesktop } from "../../lib/ipc";
import { ATLASCLOUD_ADAPTER_ID, GATEWAY_TTS_REQUEST_PROFILE, MEDIAKIT_ADAPTER_ID, speechRequestProfile } from "../../lib/providerAdapters";
import { clampUnit, type SubtitleEraseRegion } from "../../lib/subtitleErase";
import { isVideoPreparationActive, videoPreparationClient, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { PIXVERSE_PROFILE } from "../../lib/pixverse";
import { ATLAS_SEED_AUDIO_PROFILE, audioModelKey, audioStudioModels, ELEVEN_SPEECH_PROFILE, type AudioVoiceChoice } from "../workspace/audioStudio";
import { CanvasAudioLibrary, listAudioProviderVoices, SEED_AUDIO_VOICE_STYLES } from "../workspace/CanvasAudioLibrary";
import { CREATE_SOURCE_NODE_ID } from "./createModel";
import { CreateConversationCanvas } from "./createConversations";
import type { ToolJob } from "./createToolJobs";
import { waitForSavedCreateAudio } from "./useCreateSession";

const rates = [30, 60] as const;
const pathSchema = v.object({ path: v.string() });
type Point = { x: number; y: number };
const rect = (a: Point, b: Point): SubtitleEraseRegion => ({
  top_left_x: Math.min(a.x, b.x), top_left_y: Math.min(a.y, b.y),
  bottom_right_x: Math.max(a.x, b.x), bottom_right_y: Math.max(a.y, b.y),
});

export function CreateVideoResultFields({ id, path, name, busy, setBusy, onJob, onOpenSettings }: {
  readonly id: string;
  readonly path: string;
  readonly name: string;
  readonly busy: boolean;
  readonly setBusy: (busy: boolean) => void;
  readonly onJob: (job: ToolJob) => void;
  readonly onOpenSettings: () => void;
}) {
  const canvasId = useContext(CreateConversationCanvas);
  const [probe, setProbe] = useState<VideoPreparationProbe>();
  const [fps, setFps] = useState<(typeof rates)[number]>();
  const [regionMode, setRegionMode] = useState(false);
  const [region, setRegion] = useState<SubtitleEraseRegion>();
  const [draft, setDraft] = useState<SubtitleEraseRegion>();
  const video = useRef<HTMLVideoElement>(null);
  const [duration, setDuration] = useState(0);
  const [previewSeconds, setPreviewSeconds] = useState(0);
  const start = useRef<Point | null>(null);
  const [dubMode, setDubMode] = useState<"seed" | "audio" | "text">("seed");
  const [audio, setAudio] = useState("");
  const [voiceReferences, setVoiceReferences] = useState<readonly string[]>([]);
  const [voiceLibrary, setVoiceLibrary] = useState(false);
  const [voiceStyles, setVoiceStyles] = useState<readonly AudioVoiceChoice[]>([]);
  const [offset, setOffset] = useState("0");
  const [script, setScript] = useState("");
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof loadProviderCatalog>>>([]);
  const [providerKey, setProviderKey] = useState("");
  const [seedKey, setSeedKey] = useState("");
  const [lipKey, setLipKey] = useState("");
  const [eraseKey, setEraseKey] = useState("");
  const [voiceByModel, setVoiceByModel] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>();
  const processing = useRef(false);
  const speechAttempts = useRef(new Map<string, string>());
  const seedAttempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const lipAttempt = useRef<{ key: string; id: string } | undefined>(undefined);
  const interpolate = id === "interpolate";
  const dubbing = id === "dubbing";
  const lipSync = id === "lip-sync";
  const erase = id === "remove-subtitle";
  const target = { kind: "local_file", path, mediaType: "video" } as const;
  const enabled = catalog.filter(({ provider }) => provider.enabled && !provider.paused);
  const mediaKits = enabled.filter(({ provider }) => provider.adapterId === MEDIAKIT_ADAPTER_ID);
  const mediaKit = eraseKey ? mediaKits.find(entry => entry.provider.id === eraseKey) : mediaKits[0];
  const atlasLip = enabled.filter(({ provider }) => provider.adapterId === ATLASCLOUD_ADAPTER_ID)
    .map(({ provider }) => ({ key: provider.id, providerId: provider.id, definitionId: "", label: `VEED Lipsync · ${provider.displayName}` }));
  const pixVerseLip = enabled.flatMap(({ provider, models }) => models.filter(model => {
    const schema = model.operationSchema["video_generation"] as Record<string, unknown> | undefined;
    return model.remoteModelId.toLowerCase() === "pixverse-v6" && schema?.["requestProfileId"] === PIXVERSE_PROFILE;
  }).map(model => ({
    key: audioModelKey({ providerId: provider.id, modelDefinitionId: model.definitionId }),
    providerId: provider.id, definitionId: model.definitionId, label: `${model.displayName} · ${provider.displayName}`,
  })));
  const lipModels = [...atlasLip, ...pixVerseLip];
  const lipModel = lipKey ? lipModels.find(item => item.key === lipKey) : lipModels[0];
  const speechModels = audioStudioModels(catalog, "speech", "instrumental").map(item => ({
    ...item, key: audioModelKey(item.selection), profile: speechRequestProfile(item.model.operationSchema),
  }));
  const seedOptions = speechModels.filter(item => item.profile === ATLAS_SEED_AUDIO_PROFILE);
  const seedAudio = seedKey ? seedOptions.find(item => item.key === seedKey) : seedOptions[0];
  const textOptions = speechModels.filter(item => item.profile !== ATLAS_SEED_AUDIO_PROFILE);
  const binding = providerKey ? textOptions.find(item => item.key === providerKey) : textOptions[0];
  const voice = binding ? voiceByModel[binding.key] ?? "" : "";
  const eleven = binding?.profile === ELEVEN_SPEECH_PROFILE;
  const voiceOptions = useQuery({
    queryKey: ["canvas-provider-voices", binding?.selection.providerId, binding?.selection.modelDefinitionId],
    queryFn: () => listAudioProviderVoices(binding!.selection.providerId, binding!.selection.modelDefinitionId),
    enabled: dubbing && dubMode === "text" && eleven,
    staleTime: 60_000, retry: false,
  });

  useEffect(() => {
    if (!interpolate) return;
    let active = true;
    void videoPreparationClient.probe({ kind: "local_file", path, mediaType: "video" }).then(value => {
      if (!active) return;
      setProbe(value);
    }).catch(failure => { if (active) setError(failure); });
    return () => { active = false; };
  }, [interpolate, path]);

  useEffect(() => {
    if (!erase && !dubbing && !lipSync) return;
    let active = true;
    const reload = () => void loadProviderCatalog().then(value => { if (active) setCatalog(value); })
      .catch(failure => { if (active) setError(failure); });
    reload();
    const unsubscribe = subscribeProviderCatalogChanged(reload);
    return () => { active = false; unsubscribe(); };
  }, [erase, dubbing, lipSync]);

  const point = (event: PointerEvent<SVGSVGElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    return { x: clampUnit((event.clientX - bounds.left) / bounds.width), y: clampUnit((event.clientY - bounds.top) / bounds.height) };
  };
  const seconds = Number(offset);
  const canSubmit = interpolate ? !!probe && fps !== undefined && fps > probe.fps
    : lipSync ? !!lipModel
    : dubbing && dubMode === "seed" ? !!seedAudio && !!script.trim()
    : dubbing ? offset.trim() !== "" && Number.isFinite(seconds) && seconds >= 0 &&
      (dubMode === "audio" ? !!audio : !!(binding && script.trim()))
    : !!mediaKit && (!regionMode || !!region);

  const submit = async (localErase = false) => {
    if ((localErase ? !region : !canSubmit) || processing.current) return;
    processing.current = true;
    setBusy(true);
    setError(null);
    try {
      if (interpolate && probe && fps !== undefined) {
        const label = `补帧 · ${fps} FPS`;
        const job = await videoPreparationClient.start({ source: target, name: `补帧 ${fps} FPS`, operation: "interpolate_video",
          startSeconds: 0, targetFps: fps, sourceIdentity: probe.sourceIdentity });
        onJob({ kind: "preparation", id: job.jobId, label });
      } else if (lipSync && lipModel) {
        const { providerId: providerConnectionId, definitionId } = lipModel;
        const nativeLip = definitionId === "";
        let audioPath = audio;
        if (!audioPath) {
          const measured = await videoPreparationClient.probe(target);
          let original = await videoPreparationClient.start({ source: target, sourceIdentity: measured.sourceIdentity,
            name: "视频原声", operation: "extract_audio", startSeconds: 0, format: "wav" });
          const deadline = Date.now() + 30_000;
          while (isVideoPreparationActive(original) && Date.now() < deadline) {
            await new Promise(resolve => setTimeout(resolve, 500));
            original = await videoPreparationClient.get(original.jobId);
          }
          if (isVideoPreparationActive(original)) throw new Error("提取视频原声尚未完成，请稍后再试。");
          if (original.status !== "completed" || !original.output?.path) throw original.error ?? new Error("无法读取视频原声，请上传替换音频。");
          audioPath = original.output.path;
        }
        const key = JSON.stringify([lipModel.key, audio]);
        const taskId = lipAttempt.current?.key === key ? lipAttempt.current.id : crypto.randomUUID();
        lipAttempt.current = { key, id: taskId };
        const generation: StartGenerationCommand = {
          clientTaskId: taskId, canvasId, sourceNodeId: CREATE_SOURCE_NODE_ID,
          operation: "video_generation", providerConnectionId,
          modelDefinitionId: definitionId, generationCount: 1, prompt: [],
          parameters: nativeLip ? {} : { action: "lip_sync" }, outputName: "重新配音",
          explicitMedia: [
            { target, role: "reference_video", displayNameSnapshot: name },
            { target: { kind: "local_file", path: audioPath, mediaType: "audio" }, role: "reference_audio",
              displayNameSnapshot: audioPath.split(/[\\/]/).at(-1) ?? audioPath },
          ],
        };
        const submission = nativeLip
          ? invokeDesktop("start_canvas_feature_generation", v.string(), { tool: "video_lip_sync", generation })
          : generationClient.start(generation);
        const task = await submission.catch(async (failure: unknown) => {
          const registered = await generationClient.getProgress(taskId).catch(() => null);
          if (registered) return registered.summary.id;
          throw failure;
        });
        lipAttempt.current = undefined;
        onJob({ kind: "generation", id: task, label: "重新配音" });
      } else if (dubbing && dubMode === "seed" && seedAudio) {
        const directions = voiceStyles.flatMap(style => style.direction ? [style.direction] : []);
        const key = JSON.stringify([seedAudio.selection, script.trim(), voiceReferences, directions]);
        const id = seedAttempt.current?.key === key ? seedAttempt.current.id : crypto.randomUUID();
        seedAttempt.current = { key, id };
        const prompt = script.trim().split(/(@音频[1-9]\d*)/).flatMap<PromptSegment>((text, index) => {
          if (!text) return [];
          const position = index % 2 === 1 ? Number(text.slice(3)) - 1 : -1;
          const file = voiceReferences[position];
          return file ? [{ kind: "media_reference", mentionId: `voice-${position + 1}`,
            target: { kind: "local_file", path: file, mediaType: "audio" },
            displayNameSnapshot: file.split(/[\\/]/).at(-1) ?? file }] : [{ kind: "text", text }];
        });
        const task = await generationClient.start({
          clientTaskId: id, canvasId, sourceNodeId: CREATE_SOURCE_NODE_ID,
          operation: "speech_generation", providerConnectionId: seedAudio.selection.providerId,
          modelDefinitionId: seedAudio.selection.modelDefinitionId, generationCount: 1, outputName: "全能配音",
          prompt, explicitMedia: [], parameters: { audio_tool: "speech", format: "wav", audio_voice_directions: directions },
        }).catch(async (failure: unknown) => {
          const registered = await generationClient.getProgress(id).catch(() => null);
          if (registered) return registered.summary.id;
          throw failure;
        });
        seedAttempt.current = undefined;
        onJob({ kind: "generation", id: task, label: "全能配音 · Seed Audio 1.0" });
      } else if (dubbing) {
        let audioPath = audio;
        if (dubMode === "text" && binding) {
          const fingerprint = JSON.stringify([binding.key, voice.trim(), script.trim()]);
          const previous = speechAttempts.current.get(fingerprint);
          const existing = previous ? await generationClient.getProgress(previous).catch(() => null) : null;
          const retry = existing?.summary.status === "failed" || existing?.summary.status === "cancelled";
          const taskId = retry ? crypto.randomUUID() : previous ?? crypto.randomUUID();
          speechAttempts.current.set(fingerprint, taskId);
          if (existing?.summary.id !== taskId) await generationClient.start({
            clientTaskId: taskId, canvasId, sourceNodeId: CREATE_SOURCE_NODE_ID, operation: "speech_generation",
            providerConnectionId: binding.selection.providerId, modelDefinitionId: binding.selection.modelDefinitionId,
            outputName: "文本配音", generationCount: 1, prompt: [{ kind: "text", text: script.trim() }],
            parameters: {
              audio_tool: "speech", ...(binding.profile === GATEWAY_TTS_REQUEST_PROFILE ? { format: "wav" } : {}),
              ...(voice.trim() ? { audio_voice_ids: [voice.trim()] } : {}),
            },
          }).catch(async (failure: unknown) => {
            if (!await generationClient.getProgress(taskId).catch(() => null)) throw failure;
          });
          audioPath = await waitForSavedCreateAudio(taskId, 6 * 60_000, "配音仍在生成。完成后再次提交可继续合成视频。");
        }
        const requestId = crypto.randomUUID();
        const output = await invokeDesktop("compose_dubbed_video", pathSchema, { command: {
          requestId, sourcePath: path, segments: [{ audioPath, startSeconds: seconds }], outputName: "全能配音",
        } });
        onJob({ kind: "local", id: requestId, label: "全能配音", localPath: output.path, localVideo: true });
      } else if (localErase && region) {
        const measured = await videoPreparationClient.probe(target);
        const job = await videoPreparationClient.start({ source: target, name: "框选擦除字幕", operation: "erase_subtitle_region",
          startSeconds: 0, sourceIdentity: measured.sourceIdentity,
          eraseRegion: { x: region.top_left_x, y: region.top_left_y,
            width: region.bottom_right_x - region.top_left_x, height: region.bottom_right_y - region.top_left_y },
        });
        onJob({ kind: "preparation", id: job.jobId, label: "框选擦除字幕" });
      } else if (mediaKit) {
        const taskId = crypto.randomUUID();
        const generation = {
          clientTaskId: taskId, canvasId, sourceNodeId: CREATE_SOURCE_NODE_ID, outputName: "擦除字幕",
          operation: "video_generation", providerConnectionId: mediaKit.provider.id, modelDefinitionId: "",
          generationCount: 1, prompt: [], explicitMedia: [{ target, role: "reference_video", displayNameSnapshot: name }],
          parameters: regionMode ? { mode: "Text", erase_ratio_location: [region] } : { mode: "Subtitle" },
        };
        const task = await invokeDesktop("start_canvas_subtitle_erase", v.string(), { generation }).catch(async (failure: unknown) => {
          const registered = await generationClient.getProgress(taskId).catch(() => null);
          if (registered) return taskId;
          throw failure;
        });
        onJob({ kind: "generation", id: task, label: "擦除字幕" });
      }
    } catch (failure) {
      setError(failure);
    } finally {
      processing.current = false;
      setBusy(false);
    }
  };

  const visible = draft ?? region;
  return <>
    <div className="create-tool-result-source">
      <video ref={video} src={toMediaSrc(path)} aria-label={name} controls={!regionMode} playsInline preload="metadata"
        onLoadedMetadata={event => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)}
        onTimeUpdate={event => setPreviewSeconds(event.currentTarget.currentTime)} />
      {erase && regionMode && <svg aria-label="框选字幕区域" className="create-tool-subtitle-region" viewBox="0 0 100 100" preserveAspectRatio="none"
        onPointerDown={event => {
          if (busy || event.button !== 0) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = point(event);
        }}
        onPointerMove={event => { if (start.current) setDraft(rect(start.current, point(event))); }}
        onPointerCancel={() => { start.current = null; setDraft(undefined); }}
        onPointerUp={event => {
          const origin = start.current;
          start.current = null;
          setDraft(undefined);
          if (!origin) return;
          const selected = rect(origin, point(event));
          if (selected.bottom_right_x - selected.top_left_x > 0.01 && selected.bottom_right_y - selected.top_left_y > 0.01) setRegion(selected);
        }}>
        {visible && <rect x={visible.top_left_x * 100} y={visible.top_left_y * 100}
          width={(visible.bottom_right_x - visible.top_left_x) * 100} height={(visible.bottom_right_y - visible.top_left_y) * 100}
          vectorEffect="non-scaling-stroke" />}
      </svg>}
    </div>
    {interpolate && <div className="create-tool-fps">
      <div><span>当前帧率</span><strong>{probe ? `${Number(probe.fps.toFixed(2))} FPS` : "正在读取…"}</strong></div>
      <fieldset disabled={busy || !probe}>
        <legend>调整至</legend>
        <div className="create-tool-fps__rates">
          {rates.map(rate => <label key={rate}>
            <input type="radio" name="target-fps" checked={fps === rate} disabled={!!probe && rate <= probe.fps}
              onChange={() => setFps(rate)} />
            <span>{rate} FPS</span>
          </label>)}
        </div>
      </fieldset>
      {probe && probe.fps >= rates[1] && <small>当前帧率已达到 60 FPS。</small>}
    </div>}
    {erase && <>
      <div className="create-tool-toggle" aria-label="擦除方式">
        <button type="button" disabled={busy} aria-pressed={!regionMode} onClick={() => setRegionMode(false)}>智能去字幕</button>
        <button type="button" disabled={busy} aria-pressed={regionMode} onClick={() => {
          video.current?.pause();
          setRegionMode(true);
        }}>框选去字幕</button>
      </div>
      {regionMode && <>
        {duration > 0 && <label>预览位置<input type="range" min={0} max={duration} step={0.01} value={previewSeconds}
          disabled={busy} onChange={event => {
            const seconds = Number(event.currentTarget.value);
            if (video.current) video.current.currentTime = seconds;
            setPreviewSeconds(seconds);
          }} /></label>}
        <div className="create-tool-inline"><span>拖动框选要擦除的区域</span>
          {region && <button type="button" disabled={busy} onClick={() => setRegion(undefined)}>清除选区</button>}</div>
      </>}
    </>}
    {lipSync && <div className="create-tool-inline">
      {lipModels.length > 0 && <label>重新配音模型<select value={lipModel?.key ?? ""} disabled={busy}
        onChange={event => setLipKey(event.currentTarget.value)}>
        {!lipModel && <option value="" disabled>请选择模型</option>}
        {lipModels.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}
      </select></label>}
      <span>{audio ? audio.split(/[\\/]/).at(-1) : "音频原声"}</span>
      <button type="button" disabled={busy} onClick={() => {
        void pickLocalMediaFiles(["audio"], { multiple: false, title: "上传替换音频" })
          .then(([file]) => { if (file) setAudio(file); }).catch(setError);
      }}>上传音频</button>
      {audio && <button type="button" disabled={busy} onClick={() => setAudio("")}>使用原声</button>}
    </div>}
    {dubbing && <>
      <div className="create-tool-toggle" aria-label="配音来源">
        <button type="button" disabled={busy} aria-pressed={dubMode === "seed"} onClick={() => setDubMode("seed")}>全能配音</button>
        <button type="button" disabled={busy} aria-pressed={dubMode === "audio"} onClick={() => setDubMode("audio")}>上传音频</button>
        <button type="button" disabled={busy} aria-pressed={dubMode === "text"} onClick={() => setDubMode("text")}>文本配音</button>
      </div>
      {dubMode === "seed" ? <>
        <label>提示词<textarea value={script} disabled={busy}
          placeholder="输入台词并描述声音。用 @音频1 等引用音色，可用时间戳编排人声、音效与配乐。"
          onChange={event => setScript(event.currentTarget.value)} /></label>
        <div className="create-tool-inline">
          {seedOptions.length ? <label>全能配音模型<select value={seedAudio?.key ?? ""} disabled={busy}
            onChange={event => setSeedKey(event.currentTarget.value)}>
            {!seedAudio && <option value="" disabled>请选择模型</option>}
            {seedOptions.map(item => <option key={item.key} value={item.key}>{item.label} · {item.provider.displayName}</option>)}
          </select></label> : <span>Seed Audio 1.0</span>}
          <button type="button" disabled={busy || voiceReferences.length >= 3} onClick={() => {
            void pickLocalMediaFiles(["audio"], { multiple: true, title: "上传参考音频" }).then(files => {
              setVoiceReferences(previous => [...new Set([...previous, ...files])].slice(0, 3));
            }).catch(setError);
          }}>上传参考</button>
          <button type="button" disabled={busy} onClick={() => setVoiceLibrary(true)}>音色库</button>
        </div>
        {voiceStyles.length > 0 && <span>{voiceStyles.map(style => style.name).join("、")}</span>}
        {voiceLibrary && <CanvasAudioLibrary title="音色库" max={3} items={SEED_AUDIO_VOICE_STYLES} selected={voiceStyles}
          onClose={() => setVoiceLibrary(false)} onConfirm={selection => { setVoiceStyles(selection); setVoiceLibrary(false); }} />}
        {voiceReferences.map((file, index) => <div key={file} className="create-tool-inline">
          <span>{file.split(/[\\/]/).at(-1)}</span>
          <button type="button" disabled={busy} onClick={() => setScript(previous =>
            `${previous}${previous && !/\s$/.test(previous) ? " " : ""}@音频${index + 1}`)}>引用音频 {index + 1}</button>
        </div>)}
      </> : dubMode === "audio" ? <>
        <div className="create-tool-inline"><button type="button" disabled={busy} onClick={() => {
          void pickLocalMediaFiles(["audio"], { multiple: false, title: "选择 WAV 配音音频" }).then(([file]) => {
            if (!file) return;
            if (!/\.wav$/i.test(file)) throw new Error("请选择 WAV 音频。");
            setAudio(file);
            setError(null);
          }).catch(setError);
        }}>{audio ? "更换音频" : "选择 WAV 音频"}</button>{audio && <span>{audio.split(/[\\/]/).at(-1)}</span>}</div>
        {audio && <audio src={toMediaSrc(audio)} controls preload="metadata" aria-label="配音预览" />}
      </> : <>
        <label>配音文案<textarea value={script} disabled={busy} onChange={event => setScript(event.currentTarget.value)} /></label>
        {textOptions.length > 0 && <label>配音模型<select value={binding?.key ?? ""} disabled={busy}
          onChange={event => setProviderKey(event.currentTarget.value)}>
          {!binding && <option value="" disabled>请选择模型</option>}
          {textOptions.map(item => <option key={item.key} value={item.key}>{item.label} · {item.provider.displayName}</option>)}
        </select></label>}
        {binding && <label>音色{eleven
          ? <select value={voice} disabled={busy} onChange={event => setVoiceByModel({ ...voiceByModel, [binding.key]: event.currentTarget.value })}>
              <option value="">供应商默认音色</option>
              {voiceOptions.data?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          : <input value={voice} disabled={busy} placeholder="留空使用供应商默认音色"
              onChange={event => setVoiceByModel({ ...voiceByModel, [binding.key]: event.currentTarget.value })} />}</label>}
      </>}
      {dubMode !== "seed" && <label>配音起点（秒）<input type="number" min="0" step="0.01" value={offset} disabled={busy} onChange={event => setOffset(event.currentTarget.value)} /></label>}
    </>}
    {erase && mediaKits.length > 0 && <label>字幕擦除供应商<select value={mediaKit?.provider.id ?? ""} disabled={busy}
      onChange={event => setEraseKey(event.currentTarget.value)}>
      {!mediaKit && <option value="" disabled>请选择供应商</option>}
      {mediaKits.map(({ provider }) => <option key={provider.id} value={provider.id}>{provider.displayName}</option>)}
    </select></label>}
    {((erase && !mediaKit) || (lipSync && !lipModel) || (dubbing && (dubMode === "text" && !binding || dubMode === "seed" && !seedAudio))) && <div className="create-tool-inline">
      <span>{erase ? "请选择可用的字幕擦除服务。" : lipSync ? "请选择可用的重新配音服务。" :
        dubMode === "seed" ? "尚未启用 Seed Audio 1.0。" : "尚未配置文本配音模型。"}</span>
      <button type="button" onClick={onOpenSettings}>供应商与模型设置</button>
    </div>}
    <div className="create-tool-controls">
      {erase && regionMode && <button type="button" disabled={busy || !region}
        onClick={() => void submit(true)}>本地擦除</button>}
      <button type="button" className="create-tool-submit" disabled={busy || !canSubmit}
        onClick={() => void submit()}>{busy ? "正在提交…" : interpolate || lipSync ? "立即生成" :
          dubbing ? (dubMode === "seed" ? "生成音频" : "生成配音视频") : "开始擦除"}</button>
    </div>
    {(error ?? (dubbing && dubMode === "text" ? voiceOptions.error : null)) != null
      && <ErrorAlert error={error ?? voiceOptions.error} />}
  </>;
}
