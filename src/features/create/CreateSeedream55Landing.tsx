import portrait from "./assets/seedream55/portrait.webp";
import poster from "./assets/seedream55/poster.webp";
import corn from "./assets/seedream55/corn.webp";
import { SEEDREAM_55_MODEL_NAME } from "./createSeedream55";

export const seedream55Presets = [
  {
    title: "质感人像摄影", cover: portrait, tone: "#8c6b5a",
    description: "用复古胶片色彩与细腻肌肤纹理，呈现自然生动的人像。",
    prompt: "16:9 横幅，复古彩色胶片人像。一位成年亚洲女性闭眼靠近红橙色针垫花，面部特写偏左，右侧是明净的青蓝背景。保留自然雀斑、睫毛与皮肤细节，暖色日光从左上方照入。下方用浅景深虚化花枝，不加文字或边框。",
  },
  {
    title: "设计感产品海报", cover: poster, tone: "#ae8e4b",
    description: "将参考图转化为融合弥散色块与实验排版的创意海报。",
    prompt: "16:9 横向实验设计海报。将参考图主体的轮廓和代表性色彩变成多个尺度、角度和配色的弥散色块。暖白底上布置不规则网格，加入精细的英文注释和编号，留出呼吸感；保持主体可辨识。",
  },
  {
    title: "自然风光排版", cover: corn, tone: "#c7942f",
    description: "融合食材微距、手账拼贴与手绘涂鸦，打造鲜活的创意海报。",
    prompt: "16:9 横版食材创意海报。用金黄玉米粒的微距照片铺满背景，中心摆一本打开的奶油色手账，页上贴一颗玉米粒、画棕色线条和简短注释。顶部排白色弧形标题「wellness club」，整体像温暖鲜活的食材杂志。",
  },
] as const;

export function CreateSeedream55Landing({ onUse }: { onUse: (prompt: string) => void }) {
  return <section className="seedream55-landing">
    <h1>你好，想创作什么？</h1>
    <div className="seedream55-presets" role="region" aria-label="推荐">
      {seedream55Presets.map(({ title, description, prompt, cover, tone }) => (
        <button className="seedream55-preset" type="button" key={title} onClick={() => onUse(prompt)}>
          <span className="seedream55-preset__visual" style={{ backgroundColor: tone }}>
            <img src={cover} alt="" />
            <span className="seedream55-preset__caption" style={{
              background: `linear-gradient(transparent, ${tone} 42%)`,
            }}>
              <span className="seedream55-preset__badge">{SEEDREAM_55_MODEL_NAME}</span>
              <span className="seedream55-preset__line">
                <strong>{title}</strong><span className="seedream55-preset__try">试一试</span>
              </span>
            </span>
          </span>
          <span className="seedream55-preset__description">{description}</span>
        </button>
      ))}
    </div>
  </section>;
}
