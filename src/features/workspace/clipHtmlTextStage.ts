import type { ClipOverlay } from "../../lib/videoClipEditing";
import { sampleTextMotion } from "../../lib/clipTypography";

/**
 * 离屏 HTML/Canvas 花字动态文本舞台（对齐 LibTV `html-text-stage`）
 * - 将时间线花字、逐词高亮、阴影描边与动画参数渲染为透明 RGBA 画布
 * - 实时输出供 ClipGpuStage 合成，并支持导出当前帧透明 PNG 字幕层
 */
export function renderClipHtmlTextStage(
  canvas: HTMLCanvasElement,
  width: number,
  height: number,
  overlays: readonly ClipOverlay[],
  captions: readonly string[],
  seconds: number,
  reducedMotion: boolean,
  loadedFontFamilies: ReadonlyMap<string, string>,
): boolean {
  const safeW = Math.max(2, Math.round(width));
  const safeH = Math.max(2, Math.round(height));
  if (canvas.width !== safeW || canvas.height !== safeH) {
    canvas.width = safeW;
    canvas.height = safeH;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  ctx.clearRect(0, 0, safeW, safeH);

  let drewAny = false;

  for (const overlay of overlays) {
    if (seconds < overlay.start || seconds >= overlay.end || !overlay.text.trim()) continue;
    const motion = sampleTextMotion(reducedMotion ? undefined : overlay.animation, seconds - overlay.start);
    if (motion.opacity <= 0.004) continue;

    const fontPx = Math.max(12, Math.round((overlay.size / 100) * safeH));
    const fontWeight = overlay.weight ?? (overlay.bold ? 700 : 500);
    const family = overlay.font?.id ? loadedFontFamilies.get(overlay.font.id) : undefined;
    const fontSpec = `${fontWeight} ${fontPx}px ${family ? `"${family}", ` : ""}"Microsoft YaHei", "PingFang SC", system-ui, sans-serif`;

    ctx.save();
    const anchorX = (overlay.x / 100) * safeW + motion.x * (safeH / 1080);
    const anchorY = (overlay.y / 100) * safeH + motion.y * (safeH / 1080);
    ctx.translate(anchorX, anchorY);
    ctx.scale(motion.scale, motion.scale);
    ctx.globalAlpha = Math.max(0, Math.min(1, motion.opacity));
    if (motion.blur > 0.05) {
      ctx.filter = `blur(${(motion.blur * (safeH / 1080)).toFixed(2)}px)`;
    }
    ctx.font = fontSpec;
    ctx.textBaseline = "bottom";
    ctx.textAlign = "center";

    const lines = overlay.text.split("\n");
    const lineHeight = fontPx * 1.26;
    const maxLineW = Math.max(...lines.map((line) => ctx.measureText(line).width), fontPx);
    const totalH = lines.length * lineHeight;

    if (motion.reveal < 0.9999) {
      ctx.beginPath();
      ctx.rect(-maxLineW * 0.6, -totalH - fontPx * 0.4, maxLineW * 1.2 * motion.reveal, totalH + fontPx * 0.8);
      ctx.clip();
    }

    if (overlay.background) {
      const padX = fontPx * 0.42;
      const padY = fontPx * 0.22;
      ctx.fillStyle = "rgba(0, 0, 0, 0.68)";
      drawRoundedBox(ctx, -maxLineW * 0.5 - padX, -totalH - padY * 0.4, maxLineW + padX * 2, totalH + padY * 1.2, 8);
      ctx.fill();
    }

    const highlight = overlay.highlight;
    if (highlight?.enabled && highlight.words.length > 0) {
      const words = highlight.words;
      const fullWidth = words.reduce((sum, w) => sum + ctx.measureText(w.text).width, 0);
      let cursorX = -fullWidth * 0.5;
      ctx.textAlign = "left";
      for (const word of words) {
        const w = ctx.measureText(word.text).width;
        const active =
          seconds - overlay.start >= word.start &&
          seconds - overlay.start < word.end &&
          Boolean(word.text.trim());
        if (active && highlight.backgroundColor) {
          ctx.fillStyle = highlight.backgroundColor;
          drawRoundedBox(ctx, cursorX - 3, -fontPx * 1.05, w + 6, fontPx * 1.2, 5);
          ctx.fill();
        }
        ctx.lineWidth = Math.max(2, fontPx * 0.08);
        ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
        ctx.strokeText(word.text, cursorX, 0);
        ctx.fillStyle = active ? highlight.textColor : overlay.color;
        ctx.fillText(word.text, cursorX, 0);
        cursorX += w;
      }
    } else {
      ctx.lineWidth = Math.max(2, fontPx * 0.08);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
      ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
      ctx.shadowBlur = Math.max(2, fontPx * 0.14);
      lines.forEach((line, idx) => {
        const y = -(lines.length - 1 - idx) * lineHeight;
        ctx.strokeText(line, 0, y);
        ctx.fillStyle = overlay.color;
        ctx.fillText(line, 0, y);
      });
    }

    ctx.restore();
    drewAny = true;
  }

  if (captions.length > 0) {
    const captionText = captions.join("\n");
    const fontPx = Math.max(13, Math.round(0.045 * safeH));
    ctx.save();
    ctx.font = `600 ${fontPx}px "Microsoft YaHei", "PingFang SC", system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const lines = captionText.split("\n");
    const lineHeight = fontPx * 1.25;
    lines.forEach((line, idx) => {
      const y = safeH * 0.9 - (lines.length - 1 - idx) * lineHeight;
      ctx.lineWidth = Math.max(2.5, fontPx * 0.09);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.82)";
      ctx.strokeText(line, safeW * 0.5, y);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, safeW * 0.5, y);
    });
    ctx.restore();
    drewAny = true;
  }

  return drewAny;
}

function drawRoundedBox(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}
