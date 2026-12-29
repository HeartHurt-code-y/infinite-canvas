import { useEffect, useRef, useState } from "react";
import { ArrowUp, AtSign, Boxes, Maximize2, MessageSquarePlus, Minimize2, Plus, SlidersHorizontal, WandSparkles, X } from "lucide-react";
import { ErrorAlert } from "../../components/ErrorAlert";
import { pickLocalMediaFiles, inferMediaKindFromName, type MediaLibraryKind } from "../../lib/backend";
import { CreateSelect } from "./CreateSelect";
import { dramaModelKey, type DramaProject } from "./useShortDrama";
import type { CreateModelOption, CreateReference } from "./useCreateSession";

const skills = [
  ["创意生成剧本", "根据我的构想，写出有开场钩子、冲突和结尾悬念的短剧剧本。"],
  ["剧本医生", "诊断剧本中的人物动机、节奏和对白，提出可执行的修改，并示范改写。"],
  ["拉片反解剧本", "根据我添加的参考视频拆解时间段、画面、镜头运动、对白和音效，输出可编辑的分镜脚本。"],
  ["小说拆解", "从提供的小说文本提取人物、关系和情节转折，整理成短剧分集结构。"],
  ["摄影增强", "分析分镜，给出景别、机位、运镜和光线的具体修改建议。"],
  ["分镜打分", "从叙事清晰度、镜头衔接、情绪、时长和可生成性逐项评价分镜，给出建议。"],
] as const;
const mediaKinds = ["image", "video", "audio"] as const;
const newThread = "";
const referenceLimit = 6;

export interface DramaAssistantRequest {
  model: CreateModelOption;
  thread: string;
  prompt: string;
  displayPrompt: string;
  references: readonly CreateReference[];
}

export function ShortDramaRemakeAssistant({ project, models, busy, issue, expanded, onExpand, onOpenSettings, onPickAssets, onModelChange, onSubmit }: {
  project: DramaProject;
  models: readonly CreateModelOption[];
  busy: boolean;
  issue: string;
  expanded: boolean;
  onExpand: () => void;
  onOpenSettings: () => void;
  onPickAssets: (kinds: readonly MediaLibraryKind[], limit: number, apply: (items: readonly CreateReference[]) => void) => void;
  onModelChange: (key: string) => void;
  onSubmit: (request: DramaAssistantRequest) => void;
}) {
  const [thread, setThread] = useState(() => project.messages.filter(message => message.assistantThread).at(-1)?.assistantThread ?? newThread);
  const [text, setText] = useState("");
  const [references, setReferences] = useState<readonly CreateReference[]>([]);
  const [error, setError] = useState<unknown>();
  const editor = useRef<HTMLTextAreaElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const model = models.find(item => dramaModelKey(item) === project.assistantModelKey) ?? models[0];
  const modelOptions = models.map(item => ({ value: dramaModelKey(item), label: item.displayName, description: item.providerName }));
  const turns = project.messages.filter(message => message.assistantThread && message.assistantThread === thread);
  const threads = new Map<string, string>();
  for (const turn of project.messages) if (turn.assistantThread && !threads.has(turn.assistantThread)) {
    threads.set(turn.assistantThread, turn.prompt.slice(0, 28));
  }
  useEffect(() => { messages.current?.scrollTo({ top: messages.current.scrollHeight }); }, [project.messages, thread]);

  function selectThread(id: string) {
    setThread(id); setText(""); setReferences([]); setError(undefined);
  }

  function chooseSkill(instruction: string) {
    setText(value => value.trim() ? `${instruction}\n\n${value}` : instruction);
    editor.current?.focus();
  }

  function addReferences(items: readonly CreateReference[]) {
    setReferences(existing => [...existing, ...items.filter(item => !existing.some(reference =>
      reference.kind === item.kind && reference.path === item.path && reference.assetId === item.assetId &&
      reference.providerConnectionId === item.providerConnectionId))].slice(0, referenceLimit));
  }

  async function pickFiles() {
    try {
      const paths = await pickLocalMediaFiles([...mediaKinds], { multiple: true, title: "选择参考素材" });
      addReferences(paths.flatMap(path => {
        const name = path.split(/[\\/]/).at(-1) ?? path;
        const mediaType = inferMediaKindFromName(name);
        return mediaType ? [{ kind: "local_file" as const, path, name, mediaType }] : [];
      }));
    } catch (failure) { setError(failure); }
  }

  function send() {
    if (!model || busy || !text.trim()) return;
    const id = thread || crypto.randomUUID();
    const prompt = [
      "你是短剧创作助手。按用户这轮要求用中文回答。以建议或草稿的形式输出，不要声称已修改本地项目。",
      `项目：${project.title}。目标地区：${project.preferences.market}。风格：${project.preferences.style || "按创作要求"}。`,
      project.docs.script && `已有剧本：\n${project.docs.script.slice(0, 8000)}`,
      ...turns.filter(turn => turn.answer).slice(-4).map(turn => `用户：${turn.prompt}\n助手：${turn.answer?.slice(0, 3000)}`),
      `本轮要求：\n${text.trim()}`,
    ].filter(Boolean).join("\n\n");
    setThread(id); setText(""); setReferences([]); setError(undefined);
    onSubmit({ model, thread: id, prompt, displayPrompt: text.trim(), references });
  }

  return <aside className="short-drama-remake__inspector drama-remake-assistant" aria-label="短剧助手">
    <header>
      <CreateSelect className="drama-assistant__thread" ariaLabel="选择对话" value={thread || "new"}
        options={[{ value: "new", label: "新对话" }, ...Array.from(threads, ([value, label]) => ({ value, label }))]}
        onChange={value => selectThread(value === "new" ? newThread : value)} />
      <button type="button" aria-label="新对话" data-tooltip="新对话" onClick={() => { selectThread(newThread); editor.current?.focus(); }}><MessageSquarePlus size={15} /></button>
      {model ? <CreateSelect className="drama-assistant__header-model" ariaLabel="助手偏好" title="文本模型"
        icon={<SlidersHorizontal size={15} />} value={dramaModelKey(model)} options={modelOptions} onChange={onModelChange} />
        : <button type="button" aria-label="助手偏好" data-tooltip="助手偏好" onClick={onOpenSettings}><SlidersHorizontal size={15} /></button>}
      <button type="button" aria-label={expanded ? "还原助手宽度" : "展开助手"} data-tooltip={expanded ? "还原助手宽度" : "展开助手"}
        aria-pressed={expanded} onClick={onExpand}>{expanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}</button>
    </header>
    <div className="drama-assistant__body" data-empty={!turns.length} role="region" aria-label="对话" ref={messages} aria-live="polite">
      {turns.length ? turns.map(turn => <div key={turn.id} className="drama-assistant__turn">
        <p aria-label="你">{turn.prompt}</p>
        {turn.answer && <p aria-label="助手">{turn.answer}</p>}
        {turn.error ? <ErrorAlert error={turn.error} /> : !turn.answer && <p role="status">{turn.taskId ? "正在生成…" : "等待任务确认…"}</p>}
      </div>) : <div className="drama-assistant__welcome">
        <h2>和短剧助手聊聊</h2>
        <div>{skills.map(([label, instruction]) => <button key={label} type="button" onClick={() => chooseSkill(instruction)}><span aria-hidden="true">/</span>{label}</button>)}</div>
      </div>}
    </div>
    <div className="drama-assistant__composer">
      {(issue || error != null) && <ErrorAlert error={error ?? issue} />}
      {references.length > 0 && <div className="drama-assistant__references" aria-label="参考素材">
        {references.map((item, index) => <span key={`${item.name}:${index}`}>{item.name}<button type="button" aria-label={`移除${item.name}`} onClick={() => setReferences(value => value.filter((_, i) => i !== index))}><X size={12} /></button></span>)}
      </div>}
      <textarea ref={editor} aria-label="输入短剧创作想法" placeholder="输入想法、剧本或上传参考，支持 / 使用技能，@ 添加素材，和短剧 Agent 一起创作"
        value={text} onChange={event => setText(event.target.value)} onKeyDown={event => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
            event.preventDefault(); send();
          }
        }} />
      <footer>
        <button type="button" aria-label="添加本地参考" data-tooltip="添加本地参考" disabled={references.length >= referenceLimit} onClick={() => void pickFiles()}><Plus size={16} /></button>
        <CreateSelect className="drama-assistant__skill" ariaLabel="选择技能" options={skills.map(([label, value]) => ({ label, value }))}
          value="" fallbackLabel="技能" icon={<WandSparkles size={14} />} onChange={chooseSkill} />
        {model ? <CreateSelect className="drama-assistant__model" ariaLabel="助手模型" title="文本模型" icon={<Boxes size={14} />}
          options={modelOptions}
          value={dramaModelKey(model)} onChange={onModelChange} /> : <button type="button" aria-label="配置文本模型" onClick={onOpenSettings}><Boxes size={14} />偏好</button>}
        <button type="button" aria-label="引用项目资产" data-tooltip="引用项目资产" disabled={references.length >= referenceLimit}
          onClick={() => onPickAssets(mediaKinds, referenceLimit - references.length, addReferences)}><AtSign size={15} /></button>
        <button className="drama-assistant__send" type="button" aria-label="发送" disabled={!model || !text.trim() || busy} onClick={send}><ArrowUp size={16} /></button>
      </footer>
    </div>
  </aside>;
}
