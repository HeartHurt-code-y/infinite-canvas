import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useModalFocusTrap } from "../../components/useModalFocusTrap";
import {
  backendErrorMessage,
  type MediaReferenceTarget,
  type ProviderCatalogEntry,
} from "../../lib/backend";
import { prepareCanvasMediaSource } from "../../lib/videoLocalEdit";
import { videoPreparationClient, type VideoPreparationProbe } from "../../lib/videoPreparation";
import { listAudioProviderVoices } from "./CanvasAudioLibrary";
import { recognizeClipSubtitles, selectClipSpeechRecognizer } from "./clipSubtitleRecognition";
import {
  composeDubbedVideoFile,
  DUBBING_LANGUAGES,
  extractDubbingReferenceAudio,
  layoutDubbingSegments,
  listDoubaoSpeechVoices,
  listDubbingSpeechModels,
  listDubbingTextModels,
  preferredDubbingTextModel,
  synthesizeDubbingCue,
  translateDubbingCues,
  type DubbingCue,
  type DubbingLanguageOption,
} from "./canvasVideoDubbing";
import { LibTVMediaIcon } from "./LibTVMediaIcon";
import type { NodeModelSelection } from "./workspaceModel";
import "./CanvasAllFeaturesDialog.css";

export interface VideoDubbingCompletedResult {
  readonly languageCode: string;
  readonly languageLabel: string;
  readonly path: string;
  readonly durationSeconds: number;
  readonly aspectRatio?: number | undefined;
}

type LanguageJobState = {
  readonly status: "pending" | "running" | "succeeded" | "failed";
  readonly detail: string;
};

function formatCueRange(cue: DubbingCue): string {
  const fmt = (sec: number) => {
    const clamped = Math.max(0, sec);
    const m = Math.floor(clamped / 60);
    const s = (clamped % 60).toFixed(1).padStart(4, "0");
    return `${m}:${s}`;
  };
  return `${fmt(cue.start)}–${fmt(cue.end)}`;
}

export function CanvasVideoDubbingDialog({
  canvasId,
  sourceNodeKey,
  sourceName,
  sourceTarget,
  catalog,
  preferredTextModel,
  onCompleteLanguage,
  onOpenSettings,
  onClose,
}: {
  readonly canvasId: string;
  readonly sourceNodeKey: string;
  readonly sourceName: string;
  readonly sourceTarget: MediaReferenceTarget;
  readonly catalog: readonly ProviderCatalogEntry[];
  readonly preferredTextModel?: NodeModelSelection;
  readonly onCompleteLanguage: (result: VideoDubbingCompletedResult) => Promise<void>;
  readonly onOpenSettings: () => void;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const [probe, setProbe] = useState<VideoPreparationProbe | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [selectedCodes, setSelectedCodes] = useState<readonly string[]>(["en"]);
  const [cues, setCues] = useState<readonly DubbingCue[]>([]);
  const [manualScript, setManualScript] = useState("");
  const [recognizing, setRecognizing] = useState(false);
  const [textModelKey, setTextModelKey] = useState("");
  const [speechModelKey, setSpeechModelKey] = useState("");
  const [voiceByModel, setVoiceByModel] = useState<Record<string, string>>({});
  const [cloneSourceVoice, setCloneSourceVoice] = useState(true);
  const [running, setRunning] = useState(false);
  const [progressByLang, setProgressByLang] = useState<Readonly<Record<string, LanguageJobState>>>({});
  const [issue, setIssue] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const textModels = useMemo(() => listDubbingTextModels(catalog), [catalog]);
  const speechModels = useMemo(() => listDubbingSpeechModels(catalog), [catalog]);
  const selectedTextModel = useMemo(() => {
    if (textModelKey) {
      const explicit = textModels.find((item) => item.key === textModelKey);
      if (explicit) return explicit;
    }
    return preferredDubbingTextModel(textModels, preferredTextModel);
  }, [textModels, textModelKey, preferredTextModel]);
  const selectedSpeechModel = useMemo(() => {
    if (speechModelKey) {
      const explicit = speechModels.find((item) => item.key === speechModelKey);
      if (explicit) return explicit;
    }
    return speechModels[0];
  }, [speechModels, speechModelKey]);
  const recognizer = useMemo(
    () =>
      selectClipSpeechRecognizer(
        catalog,
        {
          providerId: selectedTextModel?.providerId ?? "",
          modelDefinitionId: selectedTextModel?.modelDefinitionId ?? "",
        },
        canvasId,
        sourceNodeKey,
      ),
    [catalog, selectedTextModel, canvasId, sourceNodeKey],
  );

  const doubaoVoices = useQuery({
    queryKey: ["dubbing-doubao-voices", selectedSpeechModel?.providerId, selectedSpeechModel?.modelDefinitionId],
    queryFn: () =>
      listDoubaoSpeechVoices(selectedSpeechModel!.providerId, selectedSpeechModel!.modelDefinitionId),
    enabled: Boolean(selectedSpeechModel?.usesDoubaoVoices),
    staleTime: 60_000,
    retry: false,
  });

  const providerVoices = useQuery({
    queryKey: ["dubbing-provider-voices", selectedSpeechModel?.providerId, selectedSpeechModel?.modelDefinitionId],
    queryFn: () =>
      listAudioProviderVoices(selectedSpeechModel!.providerId, selectedSpeechModel!.modelDefinitionId),
    enabled: Boolean(selectedSpeechModel?.usesProviderVoices),
    staleTime: 60_000,
    retry: false,
  });

  const currentVoice = useMemo(() => {
    if (!selectedSpeechModel) return "";
    const explicit = voiceByModel[selectedSpeechModel.key];
    if (explicit !== undefined) return explicit;
    if (selectedSpeechModel.usesDoubaoVoices) return doubaoVoices.data?.[0]?.id ?? "";
    if (selectedSpeechModel.usesProviderVoices) return providerVoices.data?.[0]?.id ?? "";
    return "";
  }, [selectedSpeechModel, voiceByModel, doubaoVoices.data, providerVoices.data]);

  useEffect(() => {
    let active = true;
    setProbe(null);
    setProbeError(null);
    void videoPreparationClient
      .probe(sourceTarget)
      .then((result) => {
        if (active) setProbe(result);
      })
      .catch((error: unknown) => {
        if (active) setProbeError(backendErrorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [sourceTarget]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const close = () => {
    if (running || recognizing) return;
    onClose();
  };
  const { ref, containerProps } = useModalFocusTrap({ active: true, onEscape: close });

  function toggleLanguage(code: string) {
    if (running) return;
    setSelectedCodes((prev) =>
      prev.includes(code) ? prev.filter((item) => item !== code) : [...prev, code],
    );
  }

  async function handleRecognizeSource() {
    if (!probe || !recognizer || recognizing || running) return;
    if (!probe.audioStreams.length) {
      setIssue("源视频不含音轨，请直接手动输入配音台词。");
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    setRecognizing(true);
    setIssue(null);
    try {
      const overlays = await recognizeClipSubtitles(
        recognizer,
        [
          {
            target: sourceTarget,
            sourceIdentity: probe.sourceIdentity,
            name: sourceName,
            start: 0,
            end: probe.durationSeconds,
            volume: 1,
            fade: false,
            caption: "",
          },
        ],
        controller.signal,
        () => {},
      );
      if (!overlays.length) {
        setIssue("未在视频原声中识别到语音，可手动输入配音台词。");
      } else {
        setCues(overlays.map((item) => ({ start: item.start, end: item.end, text: item.text })));
      }
    } catch (error) {
      if (!controller.signal.aborted) setIssue(backendErrorMessage(error));
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setRecognizing(false);
    }
  }

  const effectiveCues: readonly DubbingCue[] = useMemo(() => {
    const cleaned = cues.filter((cue) => cue.text.trim().length > 0);
    if (cleaned.length) return cleaned;
    const text = manualScript.trim();
    if (!text) return [];
    return [{ start: 0, end: probe?.durationSeconds ?? 10, text }];
  }, [cues, manualScript, probe?.durationSeconds]);

  const missingRequirements = useMemo(() => {
    const items: string[] = [];
    if (!selectedTextModel) items.push("文本翻译模型（任意已启用文本模型）");
    if (!selectedSpeechModel) items.push("语音合成模型（豆包语音 / 网关 TTS / ElevenLabs）");
    return items;
  }, [selectedTextModel, selectedSpeechModel]);

  const canStart =
    !running &&
    !recognizing &&
    probe != null &&
    selectedCodes.length > 0 &&
    selectedTextModel != null &&
    selectedSpeechModel != null &&
    (!selectedSpeechModel.usesDoubaoVoices || currentVoice.trim().length > 0) &&
    (effectiveCues.length > 0 || (recognizer != null && probe.audioStreams.length > 0));

  async function handleStart() {
    if (!canStart || !probe || !selectedTextModel || !selectedSpeechModel) return;
    const languages = selectedCodes
      .map((code) => DUBBING_LANGUAGES.find((item) => item.code === code))
      .filter((item): item is DubbingLanguageOption => item !== undefined);
    if (!languages.length) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setIssue(null);
    const initialProgress: Record<string, LanguageJobState> = {};
    for (const lang of languages) {
      initialProgress[lang.code] = { status: "pending", detail: "等待处理" };
    }
    setProgressByLang(initialProgress);

    let prepared: Awaited<ReturnType<typeof prepareCanvasMediaSource>> | null = null;
    try {
      prepared = await prepareCanvasMediaSource(sourceTarget);
      controller.signal.throwIfAborted();

      let baseCues = effectiveCues;
      if (!baseCues.length) {
        if (!recognizer || !probe.audioStreams.length) {
          throw new Error("请先输入配音台词，或配置音频理解模型识别原声。");
        }
        setProgressByLang((prev) => ({
          ...prev,
          [languages[0]!.code]: { status: "running", detail: "识别视频原声台词…" },
        }));
        const overlays = await recognizeClipSubtitles(
          recognizer,
          [
            {
              target: sourceTarget,
              sourceIdentity: probe.sourceIdentity,
              name: sourceName,
              start: 0,
              end: probe.durationSeconds,
              volume: 1,
              fade: false,
              caption: "",
            },
          ],
          controller.signal,
          () => {},
        );
        if (!overlays.length) {
          throw new Error("未在视频原声中识别到语音，请手动输入配音台词后重试。");
        }
        baseCues = overlays.map((item) => ({ start: item.start, end: item.end, text: item.text }));
        setCues(baseCues);
      }

      let referenceAudioPath: string | undefined;
      if (selectedSpeechModel.supportsVoiceClone && cloneSourceVoice && probe.audioStreams.length > 0) {
        setProgressByLang((prev) => ({
          ...prev,
          [languages[0]!.code]: { status: "running", detail: "提取原声音色参考…" },
        }));
        referenceAudioPath = await extractDubbingReferenceAudio(sourceTarget, probe, controller.signal);
      }

      const aspectRatio = probe.width > 0 && probe.height > 0 ? probe.width / probe.height : undefined;
      let succeededCount = 0;

      for (const lang of languages) {
        controller.signal.throwIfAborted();
        const setLangState = (state: LanguageJobState) =>
          setProgressByLang((prev) => ({ ...prev, [lang.code]: state }));
        try {
          setLangState({ status: "running", detail: `正在翻译为${lang.label}…` });
          const translated = await translateDubbingCues({
            canvasId,
            sourceNodeId: sourceNodeKey,
            model: selectedTextModel,
            cues: baseCues,
            targetLanguage: lang,
            videoDuration: probe.durationSeconds,
            signal: controller.signal,
          });

          const synthesizeAll = async (speechRate?: number) => {
            const synthesized: { start: number; audioPath: string; durationSeconds: number }[] = [];
            for (let i = 0; i < translated.length; i += 1) {
              const cue = translated[i]!;
              setLangState({
                status: "running",
                detail: `正在合成${lang.label}语音（${i + 1}/${translated.length}）…`,
              });
              const result = await synthesizeDubbingCue({
                canvasId,
                sourceNodeId: sourceNodeKey,
                model: selectedSpeechModel,
                text: cue.text,
                voiceId: currentVoice,
                languageCode: lang.code,
                referenceAudioPath,
                speechRate,
                signal: controller.signal,
              });
              synthesized.push({
                start: cue.start,
                audioPath: result.path,
                durationSeconds: result.durationSeconds,
              });
            }
            return synthesized;
          };

          let synthesized = await synthesizeAll();
          let layout = layoutDubbingSegments(synthesized, probe.durationSeconds);
          if (!layout.ok && selectedSpeechModel.supportsVoiceClone && layout.totalAudioDuration > 0) {
            const neededRate = Math.min(
              80,
              Math.ceil((layout.totalAudioDuration / probe.durationSeconds - 1) * 100) + 10,
            );
            setLangState({
              status: "running",
              detail: `配音略长于原视频，正在以 +${neededRate}% 语速重合成…`,
            });
            synthesized = await synthesizeAll(neededRate);
            layout = layoutDubbingSegments(synthesized, probe.durationSeconds);
          }
          if (!layout.ok) {
            throw new Error(
              `${lang.label}配音总时长（${layout.totalAudioDuration.toFixed(1)}s）超过原视频时长（${probe.durationSeconds.toFixed(1)}s），请精简台词后重试。`,
            );
          }

          setLangState({ status: "running", detail: "正在合成翻配视频…" });
          const dubbed = await composeDubbedVideoFile({
            sourcePath: prepared.path,
            segments: layout.segments,
            outputName: `${sourceName}-${lang.label}翻配`,
          });
          await onCompleteLanguage({
            languageCode: lang.code,
            languageLabel: lang.label,
            path: dubbed.path,
            durationSeconds: dubbed.durationSeconds,
            aspectRatio,
          });
          succeededCount += 1;
          setLangState({ status: "succeeded", detail: "已生成视频节点" });
        } catch (error) {
          if (controller.signal.aborted) throw error;
          setLangState({ status: "failed", detail: backendErrorMessage(error) });
        }
      }

      if (succeededCount === languages.length) {
        onClose();
      } else if (succeededCount > 0) {
        setIssue(`已完成 ${succeededCount}/${languages.length} 种语种，其余语种失败详情见上方列表。`);
      } else {
        setIssue("未能生成任何语种的翻配视频，请检查报错详情后重试。");
      }
    } catch (error) {
      if (!controller.signal.aborted) setIssue(backendErrorMessage(error));
    } finally {
      if (prepared) void prepared.release();
      if (abortRef.current === controller) abortRef.current = null;
      setRunning(false);
    }
  }

  return createPortal(
    <div
      className="canvas-all-features-scrim"
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <section
        ref={ref}
        {...containerProps}
        className="canvas-all-features canvas-all-features--dubbing"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="canvas-all-features__header">
          <h2 id={titleId}>多语种翻配</h2>
          <button
            type="button"
            className="canvas-all-features__close"
            aria-label="关闭多语种翻配"
            onClick={close}
            disabled={running || recognizing}
          >
            <LibTVMediaIcon name="library-q4-close" size={16} />
          </button>
        </header>

        <div className="canvas-dubbing__body">
          <div className="canvas-dubbing__meta">
            <strong>{sourceName}</strong>
            <span>
              {probe
                ? `${probe.durationSeconds.toFixed(1)}s · ${probe.width}×${probe.height}${probe.audioStreams.length ? " · 含原声音轨" : " · 无原声音轨"}`
                : probeError
                  ? `读取失败：${probeError}`
                  : "正在探测视频信息…"}
            </span>
          </div>

          {missingRequirements.length > 0 ? (
            <div className="canvas-dubbing__notice" role="alert">
              <span>尚未启用必需模型：{missingRequirements.join("、")}。</span>
              <button type="button" onClick={onOpenSettings}>
                打开供应商设置
              </button>
            </div>
          ) : null}

          <section className="canvas-dubbing__section">
            <div className="canvas-dubbing__section-head">
              <h3>目标语言（可多选，已选 {selectedCodes.length} 种）</h3>
            </div>
            <div className="canvas-dubbing__languages" role="group" aria-label="选择目标语言">
              {DUBBING_LANGUAGES.map((lang) => {
                const active = selectedCodes.includes(lang.code);
                return (
                  <button
                    key={lang.code}
                    type="button"
                    className="canvas-dubbing__lang-chip"
                    aria-pressed={active}
                    disabled={running}
                    onClick={() => toggleLanguage(lang.code)}
                  >
                    <span aria-hidden="true">{lang.flag}</span>
                    <span>{lang.label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="canvas-dubbing__section">
            <div className="canvas-dubbing__section-head">
              <h3>原声台词（翻译源）</h3>
              <div className="canvas-dubbing__section-actions">
                {cues.length > 0 ? (
                  <button
                    type="button"
                    disabled={running || recognizing}
                    onClick={() => {
                      setManualScript(cues.map((item) => item.text).join("\n"));
                      setCues([]);
                    }}
                  >
                    改为整段编辑
                  </button>
                ) : null}
                <button
                  type="button"
                  disabled={running || recognizing || !probe || !recognizer || !probe.audioStreams.length}
                  title={
                    !recognizer
                      ? "请在供应商设置中启用支持音频理解的 Gemini 模型"
                      : !probe?.audioStreams.length
                        ? "源视频不含音轨"
                        : "自动识别源视频语音并带时间码分段"
                  }
                  onClick={() => void handleRecognizeSource()}
                >
                  {recognizing ? "正在识别原声…" : "识别原声台词"}
                </button>
              </div>
            </div>
            {cues.length > 0 ? (
              <div className="canvas-dubbing__cues">
                {cues.map((cue, index) => (
                  <div key={`${cue.start}-${index}`} className="canvas-dubbing__cue-row">
                    <span className="canvas-dubbing__cue-time">{formatCueRange(cue)}</span>
                    <input
                      type="text"
                      value={cue.text}
                      disabled={running}
                      aria-label={`第 ${index + 1} 段台词`}
                      onChange={(event) => {
                        const text = event.target.value;
                        setCues((prev) =>
                          prev.map((item, idx) => (idx === index ? { ...item, text } : item)),
                        );
                      }}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <textarea
                className="canvas-dubbing__textarea"
                rows={3}
                disabled={running || recognizing}
                placeholder={
                  recognizer && probe?.audioStreams.length
                    ? "可直接输入需要翻配的台词，或留空并在开始翻配时自动识别视频原声…"
                    : "请输入需要翻配的台词文本…"
                }
                value={manualScript}
                onChange={(event) => setManualScript(event.target.value)}
              />
            )}
          </section>

          <section className="canvas-dubbing__section canvas-dubbing__models">
            <label className="canvas-dubbing__field">
              <span>翻译模型</span>
              <select
                disabled={running || !textModels.length}
                value={selectedTextModel?.key ?? ""}
                onChange={(event) => setTextModelKey(event.target.value)}
              >
                {textModels.length ? (
                  textModels.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))
                ) : (
                  <option value="">未配置可用文本模型</option>
                )}
              </select>
            </label>

            <label className="canvas-dubbing__field">
              <span>语音合成模型</span>
              <select
                disabled={running || !speechModels.length}
                value={selectedSpeechModel?.key ?? ""}
                onChange={(event) => setSpeechModelKey(event.target.value)}
              >
                {speechModels.length ? (
                  speechModels.map((item) => (
                    <option key={item.key} value={item.key}>
                      {item.label}
                    </option>
                  ))
                ) : (
                  <option value="">未配置可用语音合成模型</option>
                )}
              </select>
            </label>

            {selectedSpeechModel ? (
              <label className="canvas-dubbing__field">
                <span>音色</span>
                {selectedSpeechModel.usesDoubaoVoices ? (
                  <select
                    disabled={running}
                    value={currentVoice}
                    onChange={(event) =>
                      setVoiceByModel((prev) => ({ ...prev, [selectedSpeechModel.key]: event.target.value }))
                    }
                  >
                    {(doubaoVoices.data ?? []).map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name}
                      </option>
                    ))}
                  </select>
                ) : selectedSpeechModel.usesProviderVoices && (providerVoices.data?.length ?? 0) > 0 ? (
                  <select
                    disabled={running}
                    value={currentVoice}
                    onChange={(event) =>
                      setVoiceByModel((prev) => ({ ...prev, [selectedSpeechModel.key]: event.target.value }))
                    }
                  >
                    {(providerVoices.data ?? []).map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    disabled={running}
                    placeholder={
                      selectedSpeechModel.supportsVoiceClone
                        ? "留空使用默认音色或上方原声复刻"
                        : "输入音色 ID（可选）"
                    }
                    value={currentVoice}
                    onChange={(event) =>
                      setVoiceByModel((prev) => ({ ...prev, [selectedSpeechModel.key]: event.target.value }))
                    }
                  />
                )}
              </label>
            ) : null}

            {selectedSpeechModel?.supportsVoiceClone && probe && probe.audioStreams.length > 0 ? (
              <label className="canvas-dubbing__checkbox">
                <input
                  type="checkbox"
                  checked={cloneSourceVoice}
                  disabled={running}
                  onChange={(event) => setCloneSourceVoice(event.target.checked)}
                />
                <span>提取原声前 20 秒作为音色复刻参考（替换原视频音轨，不含唇形同步）</span>
              </label>
            ) : null}
          </section>

          {Object.keys(progressByLang).length > 0 ? (
            <ul className="canvas-dubbing__progress" aria-live="polite">
              {selectedCodes.map((code) => {
                const state = progressByLang[code];
                const lang = DUBBING_LANGUAGES.find((item) => item.code === code);
                if (!state || !lang) return null;
                return (
                  <li key={code} data-status={state.status}>
                    <span>
                      {lang.flag} {lang.label}
                    </span>
                    <span>{state.detail}</span>
                  </li>
                );
              })}
            </ul>
          ) : null}

          {issue ? (
            <p className="canvas-dubbing__error" role="alert">
              {issue}
            </p>
          ) : null}
        </div>

        <footer className="canvas-dubbing__footer">
          <span className="canvas-dubbing__hint">
            基于已配置模型完成翻译、语音合成与本地 FFmpeg 换轨输出（不含唇形同步）。
          </span>
          <div className="canvas-dubbing__footer-actions">
            {running || recognizing ? (
              <button
                type="button"
                className="canvas-dubbing__btn"
                onClick={() => abortRef.current?.abort()}
              >
                取消任务
              </button>
            ) : (
              <button type="button" className="canvas-dubbing__btn" onClick={close}>
                取消
              </button>
            )}
            <button
              type="button"
              className="canvas-dubbing__btn canvas-dubbing__btn--primary"
              disabled={!canStart}
              onClick={() => void handleStart()}
            >
              {running ? "翻配进行中…" : `开始翻配（${selectedCodes.length} 种语言）`}
            </button>
          </div>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
