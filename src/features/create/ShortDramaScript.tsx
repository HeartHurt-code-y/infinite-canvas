import { useEffect, useRef, useState, type TextareaHTMLAttributes } from "react";
import { Icon } from "../../components/Icon";
import { dramaEpisodeBlocks } from "./shortDramaModel";

const settingFields = [
  ["核心梗", "核心梗"], ["故事类型", "故事类型|类型"], ["一句话故事", "一句话故事"],
  ["故事梗概", "故事梗概|梗概"], ["人物小传", "人物小传"],
] as const;
const settingHeader = /^(?:[ \t]*[-*+]\s+|#{1,3}\s+)?(?:\*\*)?(核心梗|故事类型|类型|一句话故事|故事梗概|梗概|人物小传)(?:\*\*)?\s*[：:]\s*(?:\*\*)?/gm;

function chunks(value: string, separator: RegExp) {
  const starts = [...value.matchAll(separator)];
  return starts.map((start, i) => ({
    key: start[1]?.trim() || "",
    label: start[2]?.trim() || "",
    start: start.index ?? 0,
    contentStart: (start.index ?? 0) + start[0].length,
    end: starts[i + 1]?.index ?? value.length,
    text: value.slice((start.index ?? 0) + start[0].length, starts[i + 1]?.index ?? value.length).trim(),
  }));
}

export function ScriptField({ value, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const input = field.current;
    if (input && input !== document.activeElement && input.value !== value) input.value = value;
  }, [value]);
  return <textarea ref={field} defaultValue={value} {...props} />;
}

export function ShortDramaScript({ type, value, disabled, episodes, onChange }: {
  type: "setting" | "outline" | "script";
  value: string;
  disabled: boolean;
  episodes: number;
  onChange: (content: string) => void;
}) {
  const [folded, setFolded] = useState<ReadonlySet<number>>(() => new Set());
  const [plain, setPlain] = useState(false);
  const setting = type === "setting" ? chunks(value, settingHeader) : [];
  const parts = type !== "setting" ? dramaEpisodeBlocks(value) : [];
  const allFolded = parts.length > 0 && parts.every((_, index) => folded.has(index));
  const label = type === "setting" ? "故事设定" : type === "outline" ? "分集大纲" : "剧本正文";

  if (type === "setting" && setting.length && !plain) return <div className="short-drama-script-fields">
    <div className="short-drama-script-fields__meta"><span>计划集数　{episodes}</span>
      <button type="button" onClick={() => setPlain(true)}>编辑原文</button></div>
    {settingFields.map(([name, aliases], index) => {
      const part = setting.find(item => aliases.split("|").includes(item.key));
      return <label key={name}>{name}<ScriptField aria-label={name} placeholder="待补充" rows={index < 3 ? 2 : 4} disabled={disabled}
        value={part?.text ?? ""} onChange={event => {
          const change = event.target.value;
          onChange(part ? value.slice(0, part.contentStart).trimEnd() + " " + change +
            (part.end < value.length ? "\n" : "") + value.slice(part.end)
            : value.trimEnd() + `\n\n**${name}**：${change}`);
        }} /></label>;
    })}
  </div>;

  if (parts.length && !plain) return <div className="short-drama-episodes">
    <header><button type="button" aria-expanded={!allFolded} onClick={() => setFolded(allFolded ? new Set() : new Set(parts.map((_, index) => index)))}>
      <Icon name={allFolded ? "caret-right" : "caret-down"} /> {allFolded ? "展开全部" : "收起全部"} · 共 {parts.length} 集</button>
      <button type="button" onClick={() => setPlain(true)}>编辑原文</button></header>
    {value.slice(0, parts[0]?.start ?? 0).trim() ? <p>{value.slice(0, parts[0]?.start).trim()}</p> : null}
    {parts.map((part, index) => <article key={index}>
      <button type="button" aria-expanded={!folded.has(index)} onClick={() => setFolded(current => {
        const next = new Set(current);
        if (next.has(index)) next.delete(index); else next.add(index);
        return next;
      })}><Icon name={folded.has(index) ? "caret-right" : "caret-down"} />第 {part.number} 集{part.name ? ` · ${part.name}` : ""}</button>
      {!folded.has(index) ? <ScriptField aria-label={`第 ${part.number} 集${label}`} disabled={disabled} spellCheck={false}
        rows={Math.min(24, Math.max(4, part.text.split("\n").length + 1))} value={part.text}
        onChange={event => onChange(value.slice(0, part.contentStart) + "\n\n" + event.target.value +
          (part.end < value.length ? "\n\n" : "") + value.slice(part.end))} /> : null}
    </article>)}
  </div>;

  return <>
    {plain ? <div className="short-drama-script-fields__meta"><button type="button" onClick={() => setPlain(false)}>返回分栏</button></div> : null}
    <textarea className="short-drama-document__body" aria-label={label} value={value} disabled={disabled} spellCheck={false}
      onChange={event => onChange(event.target.value)} />
  </>;
}
