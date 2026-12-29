import { useState } from "react";
import { ChevronLeft, ChevronRight, Copy, FileText, ListChecks } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ErrorAlert } from "../../components/ErrorAlert";
import { ImeInput } from "../../components/ImeTextField";
import { screenplayBrief, screenplayBriefText, type ScreenplayBrief, type ScreenplayChoices, type ScreenplayStep } from "./screenplayCreation";
import type { DirectorTurn } from "./tvDirector";
import "./TvDirectorScreenplayTurn.css";

const questions = ["这次想往哪个故事方向写？", "计划创作多少集？", "希望每集多长？"] as const;
const durationOptions = [30, 60, 90, 180, 300];

function timeInSeconds(text: string) {
  const value = text.trim().match(/^(?:约\s*)?(\d+(?:\.\d+)?)\s*(分钟|分|秒钟|秒)?\s*(?:(\d+)\s*秒)?$/);
  if (!value) return 0;
  const seconds = Number(value[1]) * (value[2]?.startsWith("分") ? 60 : 1) + Number(value[3] ?? 0);
  return Number.isInteger(seconds) && seconds > 0 && seconds <= 7200 ? seconds : 0;
}

function ScreenplayQuestions({ choices, onAnswer }: {
  readonly choices: ScreenplayChoices;
  readonly onAnswer: (brief: ScreenplayBrief) => void;
}) {
  const [page, setPage] = useState(0);
  const [direction, setDirection] = useState<number | null>(null);
  const [episodes, setEpisodes] = useState(String(choices.episodes));
  const [seconds, setSeconds] = useState(String(choices.seconds));
  const episodeCount = Number(episodes);
  const duration = timeInSeconds(seconds);
  const validEpisodes = Number.isInteger(episodeCount) && episodeCount >= 1 && episodeCount <= 100;
  const valid = page === 0 ? direction !== null : page === 1 ? validEpisodes : duration > 0;
  const titles = [...new Set([choices.episodes, 1, 3, 6, 12])].slice(0, 4);
  const durations = [...new Set([choices.seconds, ...durationOptions])].slice(0, 4);
  return <section className="tv-screenplay__questions" role="group" aria-label="询问用户">
    <header><ListChecks size={16} aria-hidden="true" /><span>询问中</span><small>{page + 1} / {questions.length}</small></header>
    <h3>{questions[page]}</h3>
    <div className="tv-screenplay__answers">
      {page === 0 ? choices.directions.map((item, index) => <button type="button" key={index} aria-pressed={index === direction}
        onClick={() => { setDirection(index); setPage(1); }}>
        <strong>{item.title}</strong><span>{item.description}</span>
      </button>) : page === 1 ? <>
        {titles.map(count => <button type="button" key={count} aria-pressed={episodeCount === count}
          onClick={() => { setEpisodes(String(count)); setPage(2); }}>{count === choices.episodes ? "就按 " : ""}{count} 集</button>)}
        <ImeInput type="text" inputMode="numeric" aria-label="我来填写集数" placeholder="我来填写集数"
          value={episodes} onValueChange={setEpisodes} />
      </> : <>
        {durations.map(value => <button type="button" key={value} aria-pressed={duration === value}
          onClick={() => setSeconds(String(value))}>{value} 秒{value === 60 ? "｜更紧" : ""}</button>)}
        <ImeInput aria-label="我来填写时长" placeholder="我来填写时长" value={seconds} onValueChange={setSeconds} />
      </>}
    </div>
    <footer>
      <button type="button" aria-label="上一个问题" disabled={page === 0} onClick={() => setPage(page - 1)}><ChevronLeft size={16} /></button>
      {page < 2 ? <button type="button" aria-label="下一个问题" disabled={!valid} onClick={() => setPage(page + 1)}>
        <ChevronRight size={16} />
      </button> : <button type="button" className="tv-screenplay__primary" disabled={direction == null || !validEpisodes || !duration}
        onClick={() => { if (direction !== null) onAnswer(screenplayBrief(choices, direction, episodeCount, duration)); }}>提交</button>}
    </footer>
  </section>;
}

function screenplayProgress(step: ScreenplayStep) {
  if (step.phase === "questions") return "剧本生成中";
  if (step.phase === "outline") return "正在撰写大纲";
  if (step.phase === "episode") return `正在写第 ${step.episode ?? 1} 集`;
  return "正在修改剧本";
}

export function TvDirectorScreenplayTurn({ turn, active, waiting, preview, title, nodeExists, progress, answer, nextEpisode,
  checking, onAnswer, onEpisode, onRevise, onOpen, onLocate, onRecover, onCopy }: {
  readonly turn: DirectorTurn & { readonly screenplay: ScreenplayStep };
  readonly active: boolean;
  readonly waiting: boolean;
  readonly preview: string;
  readonly title: string;
  readonly nodeExists: boolean;
  readonly progress: boolean;
  readonly answer: DirectorTurn | undefined;
  readonly nextEpisode: number | undefined;
  readonly checking: boolean;
  readonly onAnswer: (brief: ScreenplayBrief) => void;
  readonly onEpisode: () => void;
  readonly onRevise: () => void;
  readonly onOpen: (section: string) => void;
  readonly onLocate: () => void;
  readonly onRecover: () => void;
  readonly onCopy: (reply: string) => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const step = turn.screenplay;
  const reply = turn.plan?.reply ?? preview;
  const workTitle = title.trim().replace(/^《+(.*?)》+$/s, "$1").trim();
  const titlePrefix = workTitle ? `《${workTitle}》-` : "";
  const confirmation = step.phase === "outline" && (nextEpisode === 1 || answer?.screenplay?.confirmation === "outline");
  return <section className="tv-screenplay__turn">
    {!turn.screenplay.confirmation ? <div className="tv-screenplay__message">
      {step.phase === "questions" ? <span className="tv-screenplay__message-mode">原创剧本</span> : null}
      {turn.scriptSettings && step.phase === "questions" ? <small>{turn.scriptSettings.genre} · {turn.scriptSettings.episodes ?? "自动"}{turn.scriptSettings.episodes ? " 集" : ""}</small> : null}
      <p>{turn.input}</p>
      {turn.attachments.length ? <small>{turn.attachments.join(" · ")}</small> : null}
    </div> : null}
    {(turn.status === "complete" || progress) ? <details className="tv-screenplay__asked">
      <summary>思考过程</summary>
      <p>{turn.status === "complete" ? step.choices ? "已整理创作方向" : "本阶段已完成" : screenplayProgress(step)}</p>
    </details> : null}
    {turn.status === "pending" ? <>
      <div className="tv-screenplay__progress" role="status">
        {progress ? <i aria-hidden="true" /> : null}
        <span>{progress ? screenplayProgress(step) : "待核对剧本生成"}</span>
        {nodeExists ? <button type="button" onClick={onLocate}>定位剧本</button> : null}
      </div>
      {!progress ? <button type="button" className="tv-screenplay__quiet" disabled={checking} onClick={onRecover}>查询已提交的回复</button> : null}
    </> : null}
    {turn.status === "stopped" ? <p className="tv-screenplay__progress" role="status">已停止接收剧本生成。</p> : null}
    {turn.status === "failed" ? <>
      <ErrorAlert error={turn.error ?? "没有收到回复。"} detailsText={turn.errorDetails} label="撰写原创剧本" />
      <button type="button" className="tv-screenplay__quiet" disabled={checking} onClick={onRecover}>查询任务记录</button>
    </> : null}
    {step.sections?.map(section => <div key={section.title} className="tv-screenplay__saved">
      <span role="status">创作文本已保存</span>
      <button type="button" onClick={() => onOpen(section.title)} disabled={!nodeExists}>
        <FileText size={20} aria-hidden="true" />
        <span>{titlePrefix}{section.label}</span><ChevronRight size={16} aria-hidden="true" />
      </button>
    </div>)}
    {reply ? <div className="tv-screenplay__prose"><Markdown remarkPlugins={[remarkGfm]}>{reply}</Markdown></div> : null}
    {step.choices && active && !waiting ? <ScreenplayQuestions choices={step.choices} onAnswer={onAnswer} /> :
      step.choices && answer ? <details className="tv-screenplay__asked">
        <summary>已询问</summary><p>{answer.screenplay?.brief ? screenplayBriefText(answer.screenplay.brief) : answer.input}</p>
      </details> : null}
    {confirmation && active && !waiting ? <section className="tv-screenplay__questions" role="group" aria-label="询问用户">
      <header><ListChecks size={16} aria-hidden="true" /><span>询问中</span></header>
      <h3>这个大纲能定吗？确认我就开始写这一集的正文。</h3>
      <div className="tv-screenplay__answers">
        <button type="button" aria-pressed={confirmed} onClick={() => setConfirmed(true)}>就这样，写正文</button>
        <button type="button" onClick={() => { setConfirmed(false); onRevise(); }}>我想调整大纲</button>
      </div>
      <footer><button className="tv-screenplay__primary" type="button" disabled={!confirmed} onClick={onEpisode}>提交</button></footer>
    </section> : confirmation && answer?.screenplay?.confirmation === "outline" ? <details className="tv-screenplay__asked">
      <summary>已询问</summary><p>这个大纲能定吗？确认我就开始写这一集的正文。</p><p>就这样，写正文</p>
    </details> : null}
    {active && !waiting && nextEpisode && nextEpisode > 1 ? <button type="button" className="tv-screenplay__quiet"
      onClick={onEpisode}>继续写第 {nextEpisode} 集</button> : null}
    {reply && turn.status === "complete" ? <button type="button" className="tv-screenplay__copy" aria-label="复制"
      data-tooltip="复制" onClick={() => onCopy(reply)}><Copy size={15} aria-hidden="true" /></button> : null}
  </section>;
}
