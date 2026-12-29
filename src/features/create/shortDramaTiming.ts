const shotHeading = /^([ \t]*(?:#{1,6}[ \t]+)?(?:分镜|子镜头)[ \t]*(\d+))[ \t]*(?:[（(]?[ \t]*(\d+(?:\.\d+)?)[ \t]*(?:秒|s)[ \t]*[）)]?)?[ \t]*[：:]/gim;

export function shotBeats(text: string) {
  return [...text.matchAll(shotHeading)].map(match => ({
    start: match.index,
    end: match.index + match[0].length,
    heading: match[1] ?? "",
    number: Number(match[2]),
    seconds: Number(match[3]) || undefined,
  }));
}

const tenth = (value: number) => Math.round(value * 10) / 10;

export function beatDuration(text: string) {
  const entries = shotBeats(text);
  if (!entries.length || entries.some(entry => entry.seconds === undefined)) return undefined;
  return tenth(entries.reduce((total, entry) => total + (entry.seconds ?? 0), 0));
}

export function changeBeatDuration(text: string, beat: ReturnType<typeof shotBeats>[number], seconds: number) {
  return `${text.slice(0, beat.start)}${beat.heading}（${tenth(seconds)}s）：${text.slice(beat.end)}`;
}

export function addShotBeat(text: string) {
  const entries = shotBeats(text);
  const next = 1 + Math.max(0, ...entries.map(entry => entry.number));
  return [text.trimEnd(), `分镜 ${next}（5s）：`].filter(Boolean).join("\n");
}

export function timedShotPrompt(text: string, sampleSeconds?: number) {
  const entries = shotBeats(text);
  if (!entries.length) return text;
  if (entries.some(entry => entry.seconds === undefined)) throw new Error("请补全片段内每个分镜的时长。");
  const total = beatDuration(text) ?? 0;
  const scale = sampleSeconds === undefined ? 1 : sampleSeconds / total;
  let elapsed = 0;
  let previous = 0;
  const sections = entries.map((entry, index) => {
    elapsed += entry.seconds ?? 0;
    const start = previous;
    const end = tenth(elapsed * scale);
    previous = end;
    const content = text.slice(entry.end, entries[index + 1]?.start ?? text.length).trim();
    return `${entry.heading.trim()} [${start}–${end} 秒]：${content}`;
  });
  const preamble = text.slice(0, entries[0]?.start ?? 0)
    .replace(/^[ \t]*(?:时长|duration)[ \t]*[：:]?[ \t]*\d+(?:\.\d+)?[ \t]*(?:秒|s)[ \t]*$/gim, "").trim();
  return [`片段内逐镜计时，总时长 ${previous} 秒。`, preamble, ...sections].filter(Boolean).join("\n");
}
