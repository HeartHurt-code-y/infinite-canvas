import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../../components/Icon";
import { toMediaSrc } from "../../lib/backend";
import { frontendAssetPaths } from "../../lib/frontendAssets";
import { toolMediaSrc } from "./CreateToolPreview";
import { dramaSkills } from "./shortDramaModel";
import type { DramaProject } from "./useShortDrama";

const highlights = [
  ["topics", "剧本选题库", "挑选设定，开启创作"],
  ["flash", "Seedance 2.5 Flash", "更快出片，更省成本"],
  ["write", "剧本创作", "从灵感到好故事"],
  ["canvas", "短剧画布", "无限画布，自由编排"],
  ["director", "短剧导演台", "排演布景，告别抽卡"],
  ["previs", "智能预演", "预演镜头，规划分镜"],
  ["retake", "片段重拍", "视频局部修改"],
  ["restyle", "重制转绘", "一片多版创作"],
  ["upscale", "超分工作流", "提升画质，最高至4K"],
  ["reverse", "视频拉片", "把成片变成创作教程"],
  ["character", "无头三视图角色卡", "让角色卡更精准"],
] as const;

export type DramaHighlight = (typeof highlights)[number][0];

function DramaCarousel({ className, label, unit, children }: {
  className: string;
  label: string;
  unit: string;
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);

  function measure() {
    const element = viewport.current;
    if (!element) return;
    setCanBack(element.scrollLeft > 2);
    setCanForward(element.scrollWidth - element.clientWidth - element.scrollLeft > 2);
  }

  useEffect(() => {
    if (!viewport.current) return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport.current);
    measure();
    return () => observer.disconnect();
  }, []);

  function move(direction: -1 | 1) {
    const element = viewport.current;
    if (!element) return;
    const card = element.firstElementChild?.getBoundingClientRect().width ?? 0;
    element.scrollBy({ left: direction * Math.max(card + 8, element.clientWidth * .55), behavior: "smooth" });
  }

  return <section className={`short-drama-carousel ${className}`} aria-label={label}
    data-back={canBack} data-forward={canForward}>
    <div className="short-drama-carousel__viewport" ref={viewport} onScroll={measure}>{children}</div>
    {canBack ? <button type="button" className="short-drama-carousel__previous" aria-label={`上一个${unit}`}
      onClick={() => move(-1)}><Icon name="caret-left" /></button> : null}
    {canForward ? <button type="button" className="short-drama-carousel__next" aria-label={`下一个${unit}`}
      onClick={() => move(1)}><Icon name="caret-right" /></button> : null}
  </section>;
}

export function ShortDramaSkills({ selected, onSelect }: { selected: string; onSelect: (name: string) => void }) {
  return <DramaCarousel className="short-drama-skills" label="推荐技能" unit="技能">
    {dramaSkills.map(name => <button key={name} type="button" aria-pressed={selected === name}
      onClick={() => onSelect(name)}>/ {name}</button>)}
  </DramaCarousel>;
}

export function ShortDramaHighlights({ onOpen }: { onOpen: (id: DramaHighlight, anchor: HTMLButtonElement) => void }) {
  return <DramaCarousel className="short-drama-highlights" label="亮点功能" unit="亮点功能">
      {highlights.map(([id, name, detail]) => <button type="button" key={id}
        aria-label={name} onClick={event => onOpen(id, event.currentTarget)}>
        <img src={`${frontendAssetPaths.shortDramaHighlights}${id}.webp`} alt="" draggable={false} />
        <span><strong>{name}</strong><small>{detail}</small></span>
      </button>)}
    </DramaCarousel>;
}

export function ShortDramaRecent({ projects, onSelect, onAll }: {
  projects: readonly DramaProject[];
  onSelect: (project: DramaProject) => void;
  onAll: () => void;
}) {
  const recent = [...projects].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, 6);

  return <section className="short-drama-recent" aria-label="我的短剧">
    <header><h2>我的短剧</h2><button type="button" onClick={onAll}>全部 <Icon name="caret-right" /></button></header>
    {recent.length ? <div className="short-drama-recent__cards">{recent.map(project => {
      const image = [...Object.values(project.production ?? {}).flatMap(item => item.reference ? [item.reference] : []), ...project.references]
        .find(item => item.mediaType === "image" && toolMediaSrc(item));
      const cover = image && toolMediaSrc(image);
      return <button type="button" key={project.id} onClick={() => onSelect(project)}>
        <span className="short-drama-recent__cover">{cover ? <img src={cover} alt="" draggable={false} />
          : project.videoPath ? <video src={toMediaSrc(project.videoPath)} preload="metadata" muted aria-hidden="true" />
          : <Icon name="book-open-text" />}</span>
        <strong>{project.title}</strong>
        <time dateTime={new Date(project.updatedAt).toISOString()}>{new Date(project.updatedAt).toLocaleString(undefined, {
          month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
        })}</time>
      </button>;
    })}</div> : <p>创建的短剧项目会显示在这里。</p>}
  </section>;
}
