import { useEffect, useRef, useState } from "react";
import { Film, FolderOpen, PictureInPicture2, X } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput } from "../../components/ImeTextField";
import { videoPreparationClient } from "../../lib/videoPreparation";
import type { ClipEdit, ClipVisual } from "../../lib/videoClipEditing";
import { applySpeechSuggestions, makeClipVisual, planClipSpeech, STOP_CLIP_SPEECH, type SpeechPlan, type VisualCandidate } from "./clipSpeechPlan";
import type { SubtitleRecognizer } from "./clipSubtitleRecognition";
import type { VideoClipInput } from "./workspaceModel";
import "./ClipSpeechPanel.css";

const corners = [
  { value: "top_left", label: "左上" }, { value: "top_right", label: "右上" },
  { value: "bottom_left", label: "左下" }, { value: "bottom_right", label: "右下" },
] as const;
const shortTime = (seconds: number) => seconds.toFixed(2) + " 秒";

async function prepareCandidate(target: ClipEdit["target"], name: string): Promise<VisualCandidate> {
  if (target.kind === "url") throw new Error("请先将候选视频保存到素材库。");
  const metadata = await videoPreparationClient.probe(target);
  if (metadata.durationSeconds < 0.04) throw new Error("候选视频太短。");
  return { id: crypto.randomUUID(), name, target, description: "", duration: metadata.durationSeconds, sourceIdentity: metadata.sourceIdentity };
}

export function ClipSpeechPanel({ clips, inputs, visuals, selectedVisualId, recognizer, cutIssue, blocked, time, total, onApply, onSelect,
  onSeek, onClose }: {
  readonly clips: readonly ClipEdit[];
  readonly inputs: readonly VideoClipInput[];
  readonly visuals: readonly ClipVisual[];
  readonly selectedVisualId: string | null;
  readonly recognizer: SubtitleRecognizer | undefined;
  readonly cutIssue: string | null;
  readonly blocked: boolean;
  readonly time: number;
  readonly total: number;
  readonly onApply: (clips: readonly ClipEdit[], visuals: readonly ClipVisual[]) => void;
  readonly onSelect: (id: string | null) => void;
  readonly onSeek: (time: number) => void;
  readonly onClose: () => void;
}) {
  const [candidates, setCandidates] = useState<readonly VisualCandidate[]>([]);
  const [proposal, setProposal] = useState<{ source: readonly ClipEdit[]; plan: SpeechPlan }>();
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [stage, setStage] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [sourceKey, setSourceKey] = useState("");
  const request = useRef<AbortController | null>(null);
  const [picking, setPicking] = useState(false);
  const pickerBusy = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; request.current?.abort(); };
  }, []);

  const plan = proposal?.source === clips ? proposal.plan : undefined;
  const selected = visuals.find(track => track.id === selectedVisualId);
  const available = inputs.filter(item => item.nodeType === "video" && item.target);
  const locked = blocked || Boolean(stage) || picking;

  async function pick(source: () => Promise<readonly { target: ClipEdit["target"]; name: string }[]>) {
    if (pickerBusy.current || request.current) return;
    pickerBusy.current = true;
    setPicking(true); setError(null);
    try {
      const newItems = await source();
      const incoming = await Promise.all(newItems.map(item => prepareCandidate(item.target, item.name)));
      if (!live.current || !incoming.length) return;
      const seen = new Set(candidates.map(entry => entry.sourceIdentity));
      const distinct = incoming.filter(item => {
        if (seen.has(item.sourceIdentity)) return false;
        seen.add(item.sourceIdentity); return true;
      });
      if (candidates.length + distinct.length > 30) throw new Error("本轮最多可选 30 个候选视频。");
      setCandidates(current => [...current, ...distinct]);
      setProposal(undefined);
    } catch (failure) {
      if (live.current) setError(failure);
    } finally {
      pickerBusy.current = false;
      if (live.current) setPicking(false);
    }
  }

  async function analyze() {
    if (request.current || pickerBusy.current || !recognizer || !clips.length || cutIssue && !candidates.length) return;
    const controller = new AbortController();
    request.current = controller;
    setError(null); setProposal(undefined); setChosen(new Set());
    try {
      const result = await planClipSpeech(recognizer, clips, candidates, controller.signal, !cutIssue, setStage);
      if (!controller.signal.aborted) setProposal({ plan: result, source: clips });
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      request.current = null;
      if (live.current) setStage("");
    }
  }

  function toggle(key: string, checked: boolean) {
    setChosen(current => {
      const next = new Set(current);
      if (checked) next.add(key); else next.delete(key);
      return next;
    });
  }

  function append(candidate: VisualCandidate, mode: ClipVisual["mode"]) {
    const length = Math.min(candidate.duration, total);
    if (visuals.length >= 30 || length < 0.04) return;
    const duration = Math.min(length, 3, Math.max(.04, total - time));
    const offset = Math.max(0, Math.min(time, total - duration));
    const item = makeClipVisual(candidate, offset, duration, mode);
    onApply(clips, [...visuals, item]);
    onSelect(item.id);
    onSeek(offset);
  }

  function apply() {
    if (!plan || !chosen.size) return;
    setError(null);
    try {
      const { clips: next, visuals: appended } = applySpeechSuggestions(clips,
        cutIssue ? [] : plan.cuts.filter((_, index) => chosen.has("cut-" + index)),
        plan.matches.filter((_, index) => chosen.has("match-" + index)));
      if (visuals.length + appended.length > 30) throw new Error("补充画面轨最多 30 段，请减少所选匹配。");
      onApply(next, [...visuals, ...appended]);
      if (appended[0]) { onSelect(appended[0].id); onSeek(appended[0].offset); }
      setProposal(undefined);
      setChosen(new Set());
    } catch (failure) { setError(failure); }
  }

  function updateVisual(changes: Partial<ClipVisual>) {
    if (!selected) return;
    onApply(clips, visuals.map(track => track.id === selected.id ? { ...track, ...changes } : track));
  }

  return <section className="clip-timeline__export-menu clip-timeline__export-dialog clip-speech-panel" aria-label="口播智能剪辑">
    <header><strong>口播智能剪辑</strong><button type="button" aria-label="关闭口播智能剪辑" onClick={onClose}><X size={16} aria-hidden /></button></header>
    {error ? <ErrorAlert error={error} label="口播剪辑未完成" /> : null}
    <div className="clip-speech-actions">
      <button type="button" className="clip-timeline__export-button" disabled={locked || !recognizer || (!candidates.length && Boolean(cutIssue))}
        onClick={() => void analyze()}>分析口播和补充画面</button>
      {stage && <button type="button" onClick={() => { request.current?.abort(STOP_CLIP_SPEECH); setStage("正在停止分析…"); }}>停止分析</button>}
    </div>
    {stage ? <p role="status">{stage}</p> : <p>{recognizer
      ? "使用 " + recognizer.providerName + " 分析原声与已添加视频的代表帧。勾选后才修改时间轴。"
      : "在全局设置启用支持音频理解的文本模型后，可分析口播。补充画面和画中画可直接添加。"}</p>}
    {cutIssue && <p>{cutIssue}</p>}

    {proposal && !plan && <p role="status">主视频时间轴已变更，请重新分析剪切建议。</p>}
    {plan && <div className="clip-speech-review">
      {!plan.cuts.length && !plan.matches.length && <p role="status">没有足够明确的剪切或补充画面建议。</p>}
      {plan.cuts.length > 0 && <>
        <div className="clip-speech-actions"><strong>去口水词与重复</strong>
          <button type="button" disabled={locked || Boolean(cutIssue)}
            onClick={() => setChosen(current => new Set([...current, ...plan.cuts.map((_, index) => "cut-" + index)]))}>全选剪切</button></div>
        {plan.cuts.map((cut, index) => <div className="clip-speech-suggestion" key={index}>
          <label><input type="checkbox" disabled={locked || Boolean(cutIssue)} checked={chosen.has("cut-" + index)}
            onChange={event => toggle("cut-" + index, event.target.checked)} />
            {cut.kind === "filler" ? "口水词" : "重复"} · {cut.quote}</label>
          <button type="button" onClick={() => onSeek(cut.start)}>{shortTime(cut.start)}–{shortTime(cut.end)}</button>
        </div>)}
      </>}
      {plan.matches.length > 0 && <>
        <strong>自动匹配补充画面</strong>
        {plan.matches.map((match, index) => <div className="clip-speech-suggestion" key={index}>
          <label><input type="checkbox" disabled={locked} checked={chosen.has("match-" + index)}
            onChange={event => toggle("match-" + index, event.target.checked)} />
            {match.candidate.name} · {match.quote}</label>
          <button type="button" onClick={() => onSeek(match.start)}>{shortTime(match.start)}</button>
        </div>)}
      </>}
      {plan.cuts.length + plan.matches.length > 0 && <button type="button" className="clip-timeline__export-button" disabled={locked || !chosen.size}
        onClick={apply}>应用所选建议</button>}
    </div>}

    <details open>
      <summary>补充画面素材</summary>
      <div className="clip-speech-actions">
        <button type="button" disabled={locked} onClick={() => void pick(async () => {
          const { open } = await import("@tauri-apps/plugin-dialog");
          const paths = await open({ title: "添加补充画面素材", multiple: true, filters: [{ name: "视频", extensions: ["mp4", "mov", "webm", "mkv", "avi"] }] });
          return (Array.isArray(paths) ? paths : []).map(path => ({
            target: { kind: "local_file", path, mediaType: "video" },
            name: path.split(/[\\/]/).at(-1) ?? "视频素材",
          }));
        })}><FolderOpen size={15} aria-hidden />选本地视频</button>
        {!!available.length && <>
          <CanvasSelect ariaLabel="已连接的候选视频" value={sourceKey} disabled={locked}
            options={available.map(item => ({ value: item.key, label: item.name }))} onChange={setSourceKey} />
          <button type="button" disabled={locked || !sourceKey} onClick={() => {
            const source = available.find(item => item.key === sourceKey);
            if (source?.target) {
              const target = source.target;
              void pick(async () => [{ target, name: source.name }]);
            }
          }}>添加已连接视频</button>
        </>}
      </div>
      {candidates.map(candidate => <div className="clip-speech-candidate" key={candidate.id}>
        <strong>{candidate.name}</strong>
        <ImeInput value={candidate.description} disabled={locked} maxLength={120} placeholder="补充画面内容（可选）"
          aria-label={"描述" + candidate.name} onValueChange={description => {
            setCandidates(items => items.map(item => item.id === candidate.id ? { ...item, description } : item));
            setProposal(undefined);
          }} />
        <div className="clip-speech-actions">
          <button type="button" disabled={locked || visuals.length >= 30} onClick={() => append(candidate, "b_roll")}><Film size={14} aria-hidden />作为补充画面</button>
          <button type="button" disabled={locked || visuals.length >= 30} onClick={() => append(candidate, "picture_in_picture")}><PictureInPicture2 size={14} aria-hidden />作为画中画</button>
          <button type="button" disabled={locked} aria-label={"移除候选 " + candidate.name} onClick={() => {
            setCandidates(current => current.filter(item => item.id !== candidate.id));
            setProposal(undefined);
          }}><X size={14} aria-hidden /></button>
        </div>
      </div>)}
    </details>
    {!!visuals.length && <details open>
      <summary>补充画面轨（{visuals.length}）</summary>
      <CanvasSelect ariaLabel="编辑补充画面片段" value={selectedVisualId ?? ""} disabled={locked}
        options={visuals.map(track => ({ value: track.id, label: track.name + " · " + shortTime(track.offset) }))}
        onChange={id => { onSelect(id); const track = visuals.find(entry => entry.id === id); if (track) onSeek(track.offset); }} />
      {selected && <fieldset className="clip-speech-track" disabled={locked}>
        <legend>{selected.name}</legend>
        <CanvasSelect ariaLabel="补充画面布局" value={selected.mode}
          options={[{ value: "b_roll", label: "全屏补充画面" }, { value: "picture_in_picture", label: "画中画" }]}
          onChange={mode => updateVisual({ mode: mode === "b_roll" ? "b_roll" : "picture_in_picture" })} />
        {([
          ["offset", "时间轴起点（秒）", 0, Math.max(0, total - .04)],
          ["start", "源片入点（秒）", 0, selected.end - .04],
          ["end", "源片出点（秒）", selected.start + .04, candidates.find(item => item.sourceIdentity === selected.sourceIdentity)?.duration ?? Infinity],
        ] as const).map(([key, label, min, max]) => <label key={selected.id + key + selected[key]}>{label}
          <input type="number" min={min} max={Number.isFinite(max) ? max : undefined} step={.01} defaultValue={Number(selected[key].toFixed(3))}
            onBlur={event => {
              const value = event.currentTarget.valueAsNumber;
              if (!Number.isFinite(value) || value < min || value > max) {
                event.currentTarget.value = String(Number(selected[key].toFixed(3)));
                return;
              }
              if (Math.abs(value - selected[key]) > .00051) updateVisual({ [key]: value });
            }} onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
        </label>)}
        {selected.mode === "picture_in_picture" && <>
          <CanvasSelect ariaLabel="画中画位置" value={selected.corner} options={corners}
            onChange={corner => { const item = corners.find(value => value.value === corner); if (item) updateVisual({ corner: item.value }); }} />
          <label>画中画大小 {Math.round(selected.scale * 100)}%
            <input type="range" min={.15} max={.75} step={.01} value={selected.scale}
              onChange={event => updateVisual({ scale: event.target.valueAsNumber })} /></label>
        </>}
        <button type="button" onClick={() => { onApply(clips, visuals.filter(track => track.id !== selected.id)); onSelect(null); }}>移除片段</button>
      </fieldset>}
    </details>}
  </section>;
}
