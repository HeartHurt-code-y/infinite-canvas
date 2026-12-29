import type { ReactNode } from "react";
import { Icon } from "../../components/Icon";
import type { AgentSkill } from "./createAgentModel";
import { toolCover } from "./createTools";
import type { CreatePage } from "./CreateSidebar";
import "./CreateLanding.css";

const links = [
  ["shortDrama", "短剧工作室", "短剧全流程创作", "video_edit"],
  ["motion", "动效工作室", "选择风格快速开启", "video_multi_size"],
  ["boards", "无限画布", "串联灵感，自由创作", "image.panorama"],
  ["tools", "视频复刻", "爆款视频，全新演绎", "video_recreate"],
  ["tools", "智能编辑", "标记画面，精准修改", "smart_edit"],
  ["marketing", "营销工作室", "轻松做爆款", "product_poster"],
  ["tools", "视频局部重拍", "重新生成指定片段", "video_partial_reshoot"],
  ["tools", "智能超清", "提升图片和视频清晰度", "super_resolution"],
] as const;

export function CreateLandingHeader({ onCanvas }: { readonly onCanvas: () => void }) {
  return <header className="create-landing-header">
    <h1>你好，今天想要创作什么?</h1>
    <div className="create-landing-header__switch" role="group" aria-label="创作类型">
      <button type="button" aria-pressed="true">生成</button>
      <button type="button" aria-pressed="false" onClick={onCanvas}>画布</button>
    </div>
  </header>;
}

export function CreateLandingLinks({ skills, onSkill, onOpenSkills, onOpen, skillBrowser }: {
  readonly skillBrowser: ReactNode;
  readonly skills: readonly AgentSkill[];
  readonly onSkill: (skill: AgentSkill) => void;
  readonly onOpenSkills: () => void;
  readonly onOpen: (page: CreatePage, toolId?: string) => void;
}) {
  return <div className="create-landing-links">
    <div className="create-landing-links__skills" aria-label="推荐技能">
      {skills.slice(0, 7).map(item => <button key={item.id} type="button" onClick={() => onSkill(item)}>/ {item.name}</button>)}
      <button type="button" onClick={onOpenSkills}>更多技能 <Icon name="caret-right" size="xs" /></button>
      <button type="button" onClick={() => {
        const tools = document.getElementById("create-landing-tools");
        tools?.focus({ preventScroll: true });
        tools?.scrollIntoView({ block: "end" });
      }}>
        创作工具 <Icon name="caret-right" size="xs" />
      </button>
    </div>
    {skillBrowser}
    <section id="create-landing-tools" className="create-landing-links__shortcuts" aria-label="创作入口" tabIndex={-1}>
      {links.map(([page, title, subtitle, image]) =>
        <button key={title} type="button" onClick={() => onOpen(page, page === "tools" ? image : undefined)}>
          <img src={toolCover(image)} alt="" loading="lazy" />
          <span><strong>{title}</strong><small>{subtitle}</small></span>
        </button>)}
    </section>
  </div>;
}

