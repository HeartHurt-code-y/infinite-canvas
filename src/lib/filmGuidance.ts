export interface FilmGuidance {
  readonly palette: readonly string[];
  readonly paletteName?: string | undefined;
  readonly composition: string;
  readonly style: string;
  readonly rhythm: string;
}

export const EMPTY_FILM_GUIDANCE: FilmGuidance = { palette: [], composition: "", style: "", rhythm: "" };

export function filmGuidanceInstruction(guide: FilmGuidance | undefined): string {
  if (!guide) return "";
  const colors = guide.palette.filter(color => /^#[\da-f]{6}$/i.test(color));
  const aspects = [
    colors.length ? "配色（按主色、辅色、点缀色顺序）：" + colors.join("、") : "",
    guide.composition.trim() ? "构图：" + guide.composition.trim() : "",
    guide.style.trim() ? "视觉风格：" + guide.style.trim() : "",
    guide.rhythm.trim() ? "画面节奏：" + guide.rhythm.trim() : "",
  ].filter(Boolean);
  return aspects.length ? ["影视指导", ...aspects].join("\n") : "";
}
