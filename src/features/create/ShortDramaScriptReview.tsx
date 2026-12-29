import { useState, type FormEvent } from "react";
import { Icon } from "../../components/Icon";
import { dramaDocuments, type DramaDocument } from "./shortDramaModel";
import type { DramaProject } from "./useShortDrama";

export type ScriptDecision = "read" | "revise" | "produce" | "other";

const nextSteps = [
  ["read", "先看看剧本再定", "查看剧本正文，满意后再推进"],
  ["revise", "调整剧本内容", "根据你提供的修改意见调整对白、结局或人物细节"],
  ["produce", "进入剧本分析开始制作", "分析正文，整理角色与场景设定，然后进入分镜制作"],
] as const;

export function ShortDramaNextStep({ title, disabled, onSubmit }: {
  title: string;
  disabled: boolean;
  onSubmit: (decision: ScriptDecision, note: string) => void;
}) {
  const [decision, setDecision] = useState<ScriptDecision>("read");
  const [note, setNote] = useState("");
  const [other, setOther] = useState(false);
  const [otherLabel, setOtherLabel] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || decision === "other" && !otherLabel.trim()) return;
    onSubmit(decision, decision === "other" ? [otherLabel.trim(), note.trim()].filter(Boolean).join("\n") : note.trim());
  }

  return <form className="short-drama-next-step" onSubmit={submit}>
    <details open>
      <summary>《{title}》剧本已完成 <Icon name="caret-down" /></summary>
      <fieldset>
        <legend>1. 剧本下一步怎么处理？</legend>
        {nextSteps.map(([id, label, hint]) => <label className="short-drama-next-step__option" key={id}>
          <input type="radio" name="short-drama-decision" checked={decision === id} onChange={() => setDecision(id)} />
          <span>{label}<small>{hint}</small></span>
        </label>)}
        {other ? <label className="short-drama-next-step__option">
          <input type="radio" name="short-drama-decision" checked={decision === "other"} onChange={() => setDecision("other")} />
          <input aria-label="自定义选项" placeholder="输入其他处理方式" value={otherLabel}
            onFocus={() => setDecision("other")} onChange={event => setOtherLabel(event.target.value)} />
        </label> : <button type="button" onClick={() => { setOther(true); setDecision("other"); }}><Icon name="plus" />添加选项</button>}
      </fieldset>
      <label className="short-drama-next-step__note">2. 有想补充或修改的地方吗？ <small>（可选）</small>
        <textarea placeholder="请输入您的回答" value={note} onChange={event => setNote(event.target.value)} rows={2} />
      </label>
    </details>
    <button className="short-drama-next-step__submit" type="submit" disabled={disabled || decision === "other" && !otherLabel.trim()}>提交</button>
  </form>;
}

export function ShortDramaScriptHistory({ project, disabled, onRestore }: {
  project: DramaProject;
  disabled: boolean;
  onRestore: (document: DramaDocument, content: string | undefined) => void;
}) {
  const [revisionId, setRevisionId] = useState(project.versions[0]?.id ?? "");
  const [document, setDocument] = useState<DramaDocument>("script");
  const revision = project.versions.find(item => item.id === revisionId);
  const before = revision?.docs[document];
  const after = project.docs[document];

  return <section className="short-drama-script-history" aria-label="剧本修改历史">
    <h1>剧本修改历史</h1>
    {project.versions.length ? <>
      <div className="short-drama-docbar">
        <div role="group" aria-label="剧本文档">
          {dramaDocuments.filter(([id]) => id !== "assets" && id !== "shots").map(([id, label]) =>
            <button key={id} type="button" aria-pressed={document === id} onClick={() => setDocument(id)}>{label}</button>)}
        </div>
        <label>历史版本 <select value={revisionId} onChange={event => setRevisionId(event.target.value)}>
          {project.versions.map(version => <option key={version.id} value={version.id}>{new Date(version.time).toLocaleString()}</option>)}
        </select></label>
      </div>
      <div className="short-drama-script-history__diff">
        <section aria-label="历史内容"><h2>历史版本</h2><pre>{before || "此版本中没有此文档。"}</pre></section>
        <section aria-label="当前内容"><h2>当前版本</h2><pre>{after || "当前文档为空。"}</pre></section>
      </div>
      <div className="short-drama-doc-actions">
        <button type="button" disabled={disabled || !revision || before === after} onClick={() => onRestore(document, before)}>
          恢复此文档
        </button>
      </div>
    </> : <p className="short-drama-empty">还没有旧版本。</p>}
  </section>;
}
