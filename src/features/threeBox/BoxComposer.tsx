import { useRef, useState, type ReactNode } from "react";
import { Clock3, Film, ImagePlus, Plus, RectangleHorizontal, Sparkles, Upload, X } from "lucide-react";
import { CanvasSelect } from "../../components/CanvasSelect";
import { localBase64AssetClient, liblibHistoryClient, pickPromptMultimodalFiles, type PromptReferenceInput } from "../../lib/backend";
import { CanvasHistoryPicker } from "../workspace/CanvasHistoryPicker";
import { ratios, type BoxModel, type Ratio } from "./boxProject";

export function BoxPopover({ label, trigger, children }: { label: string; trigger: ReactNode; children: (close: () => void) => ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);
  const button = useRef<HTMLElement>(null);
  function close() { ref.current?.removeAttribute("open"); button.current?.focus({ preventScroll: true }); }
  return <details ref={ref} className="box-pop" onBlur={e => {
    if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.removeAttribute("open");
  }} onKeyDown={e => {
    if (e.key === "Escape" && ref.current?.open && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault(); e.stopPropagation(); close();
    }
  }}><summary ref={el => { button.current = el; }} aria-label={label}>{trigger}</summary>
    <div className="box-pop__menu">{children(close)}</div>
  </details>;
}

export function RatioMenu({ ratio, change }: { ratio: Ratio; change: (ratio: Ratio) => void }) {
  return <BoxPopover label={`画面比例: ${ratio}`} trigger={<><RectangleHorizontal size={15} /> {ratio}</>}>
    {close => <><strong>画面比例</strong><div className="box-pop__ratios">{ratios.map(value => <button key={value} type="button"
      aria-pressed={value === ratio} onClick={() => { change(value); close(); }}><RectangleHorizontal size={17}/>{value}</button>)}</div></>}
  </BoxPopover>;
}

export function BoxComposer({ prompt, changePrompt, model, models, changeModel, ratio, changeRatio, duration,
  changeDuration, compact = false, busy, onSubmit, onError, extra }: {
  prompt: string; changePrompt: (value: string) => void;
  model: string; models: BoxModel[]; changeModel: (value: string) => void;
  ratio: Ratio; changeRatio: (value: Ratio) => void; duration: number | null; changeDuration: (value: number | null) => void;
  compact?: boolean; busy: boolean; onSubmit: (references: PromptReferenceInput[]) => Promise<boolean>;
  onError: (error: unknown) => void; extra?: ReactNode;
}) {
  const [refs, setRefs] = useState<PromptReferenceInput[]>([]);
  const [history, setHistory] = useState(false);
  const historyFocus = useRef<HTMLDivElement>(null);
  const [fixedDuration, setFixedDuration] = useState(duration ?? 15);
  const [attaching, setAttaching] = useState(false);
  const attach = async () => {
    setAttaching(true);
    try {
      const files = await pickPromptMultimodalFiles({ title: "上传 3D-BOX 参考图", kinds: ["image"] });
      if (files.length) setRefs(old => [...old, ...files.map(({ localPath, displayName }): PromptReferenceInput => ({
        displayName, target: { kind: "local_file", path: localPath, mediaType: "image" },
      }))]);
    } catch (error) { onError(error); }
    finally { setAttaching(false); }
  };
  const placeholder = compact ? "选中一个元素或机位，描述如何调整…" : "描述场景、人物动作和镜头怎么动，AI 帮你生成 3D 动画预演";
  return <form className={`box-composer${compact ? " box-composer--compact" : ""}`} onSubmit={e => {
    e.preventDefault(); if ((prompt.trim() || refs.length) && !busy && !attaching) void onSubmit(refs).then(ok => { if (ok) setRefs([]); });
  }}>
    {refs.length ? <div className="box-composer__refs">{refs.map((ref, i) => <div key={`${ref.displayName}/${i}`}>
      <ImagePlus size={14}/><span>{ref.displayName}</span><button type="button" aria-label={`移除 ${ref.displayName}`}
        onClick={() => setRefs(old => old.filter((_, index) => index !== i))}><X size={12}/></button></div>)}</div> : null}
    <textarea aria-label={placeholder} value={prompt} onChange={e => changePrompt(e.target.value)} placeholder={placeholder}
      onKeyDown={e => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.form?.requestSubmit(); } }}/>
    <div className="box-composer__bar">
      <div ref={historyFocus} tabIndex={-1}><BoxPopover label="添加附件" trigger={<Plus size={17}/>}>{close => <>
        <button type="button" disabled={attaching} onClick={() => { close(); void attach(); }}><Upload size={15}/>本地上传</button>
        <button type="button" onClick={() => { close(); setHistory(true); }}><Film size={15}/>从生成历史选择</button>
      </>}</BoxPopover></div>
      {extra}
      <CanvasSelect ariaLabel="模型选择" value={model} options={models.length ? models : [{ value: "", label: "未配置文本模型", disabled: true }]}
        className="box-select" menuClassName="box-select-menu" menuWidth={265} preferAbove={compact} onChange={changeModel}
        selectedIcon={<Sparkles size={15}/>} />
      {!compact && <><RatioMenu ratio={ratio} change={changeRatio}/>
        <BoxPopover label={`时长: ${duration === null ? "自动" : `${duration} 秒`}`} trigger={<><Clock3 size={16}/>{duration === null ? "自动" : `${duration} 秒`}</>}>
          {() => <div className="box-pop__duration"><strong>{duration === null ? "自动" : `${duration} 秒`}</strong>
            <label>Agent 自动匹配<input type="checkbox" role="switch" checked={duration === null} onChange={e => changeDuration(e.target.checked ? null : fixedDuration)} /></label>
            {duration !== null && <label>时长<input type="range" min={3} max={30} value={duration} onChange={e => {
              const value = Number(e.target.value); setFixedDuration(value); changeDuration(value);
            }}/></label>}
          </div>}
        </BoxPopover></>}
      <button type="submit" className="box-primary box-composer__send" disabled={busy || attaching || !(prompt.trim() || refs.length)}
        aria-label={compact ? "生成场景" : "生成"}><Sparkles size={18}/>{!compact && (busy ? "生成中" : "生成")}</button>
    </div>
    {history && <CanvasHistoryPicker returnFocusRef={historyFocus} onClose={() => setHistory(false)} onConfirm={async items => {
      if (items.some(item => item.mediaType !== "image")) { onError(new Error("3D-BOX 参考附件请选择图片")); return false; }
      try {
        const next = await Promise.all(items.map(async (item): Promise<PromptReferenceInput> => {
          if (item.source === "local") {
            const displayName = item.displayName ?? item.finalPath.split(/[\\/]/).at(-1) ?? "参考图";
            const saved = await localBase64AssetClient.importAsset({ localPath: item.finalPath, name: displayName });
            return { displayName, target: { kind: "local_base64_asset", assetId: saved.id, mediaType: "image" } };
          }
          const saved = await liblibHistoryClient.import(item, null);
          return { displayName: item.name, target: { kind: "local_base64_asset", assetId: saved.id, mediaType: "image" } };
        }));
        setRefs(old => [...old, ...next]); return true;
      } catch (error) { onError(error); return false; }
    }}/>} 
  </form>;
}
