import type { CanvasNodeRect } from "./workspaceModel";

export function videoNodeEditorPlacement(
  node: CanvasNodeRect,
  viewport: { readonly width: number; readonly height: number },
  editorHeight: number,
  zoom: number,
  bottomClearance: number,
  preferredWidth = 660,
  preferredGap = 8,
  keepNodeVisible = false,
) {
  const margin = 8;
  /*
   * 原站 liblib 的编辑层比节点宽（约 1145px），因为它那一行里还挂着
   * 「+参考 / 标记 / 角色库 / 运镜」和参考缩略图。本项目的编辑区没有这排
   * 内容，宽度沿用 660px——把它拉成 1145 只会留大片空白。
   */
  const width = Math.max(0, Math.min(preferredWidth, viewport.width - margin * 2));
  let maxHeight = Math.max(0, viewport.height - bottomClearance - margin * 2);
  const height = Math.min(editorHeight, maxHeight);
  const gap = preferredGap * zoom;
  const below = node.y + node.height + gap;
  // 节点名称位于媒体框上方；向上避让时一并留出标题的空间。
  const upperEdge = node.y - gap - 32 * zoom;
  const above = upperEdge - height;
  const bottom = viewport.height - bottomClearance - margin;
  let top =
    below + height <= bottom ? below : above >= margin ? above : Math.min(below, bottom - height);
  if (keepNodeVisible && below + height > bottom && above < margin) {
    const aboveRoom = upperEdge - margin;
    const belowRoom = bottom - below;
    const availableRoom = Math.max(aboveRoom, belowRoom);
    // 保留四个音频标签的高度。高级设置在编辑区内滚动，波形和播放按钮仍可点击。
    if (availableRoom >= 186) {
      maxHeight = Math.min(maxHeight, availableRoom);
      top = belowRoom >= aboveRoom ? below : upperEdge - maxHeight;
    }
  }
  return {
    width,
    maxHeight,
    left: Math.max(
      margin,
      Math.min(node.x + node.width / 2 - width / 2, viewport.width - width - margin),
    ),
    top: Math.max(margin, top),
  };
}
