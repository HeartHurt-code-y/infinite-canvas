/*
 * 产物菜单的**数据**部分（与浮层组件分开，避免一个文件既导出组件又导出函数）。
 *
 * 原站活体实测（2026-10-22）：
 *   图片：复制 / 用作参考图 / 创建主体 / ── / 发布 / 删除 / 举报
 *   视频：    用作参考视频 / 创建主体 / ── / 发布 / 删除 / 举报
 * （视频没有「复制」；「创建主体」与「发布」之间有一道分隔线
 *   `.operation-menu-divider-QRo0ov`。）
 *
 */
import type { JimengIconName } from "./JimengIcon";
type ProductAction = "copy" | "as-reference" | "create-subject" | "publish" | "delete" | "report";

/** 浮层里的一项。 */
export interface RecordMenuEntry {
  readonly id: string;
  readonly label: string;
  readonly icon: JimengIconName;
  readonly hint: string;
  readonly disabled: boolean;
  /** 这项前面带一道分隔线。 */
  readonly dividerBefore: boolean;
  /** 「多角度」那枚 New 角标。 */
  /** 点下去要做什么。 */
  readonly onSelect: () => void;
}

/** 原站的产物菜单条目表。 */
const PRODUCT_MENU: readonly {
  readonly id: ProductAction;
  readonly label: string;
  readonly icon: JimengIconName;
  readonly hint: string;
  /** 只在图片产物菜单里出现。 */
  readonly imageOnly?: boolean;
  /** 这道分隔线在「创建主体」与「发布」之间。 */
  readonly dividerBefore?: boolean;
}[] = [
  {
    id: "copy",
    label: "复制",
    icon: "assetCopy",
    hint: "图片尚未就绪",
    imageOnly: true,
  },
  {
    id: "as-reference",
    label: "用作参考图",
    icon: "toolAsReferenceImage",
    hint: "产物还没落到本机，暂时不能作为参考素材",
  },
  {
    id: "create-subject",
    label: "创建主体",
    icon: "assetCreateSubject",
    hint: "请先保存图片产物。",
  },
  {
    id: "publish",
    label: "发布",
    icon: "assetPublish",
    hint: "需要社区服务",
    dividerBefore: true,
  },
  { id: "delete", label: "删除", icon: "assetTrash", hint: "暂无可移除的产物" },
  { id: "report", label: "举报", icon: "assetReport", hint: "需要社区服务" },
];

/**
 * 造一份产物菜单的条目表。
 *
 * @param kind 产物媒体类型：图片才有「复制」。
 * @param actions 当前产物可执行的动作。
 */
export function productMenuEntries(
  kind: "image" | "video",
  actions: Readonly<Partial<Record<ProductAction, () => void>>>,
  onClose: () => void,
): readonly RecordMenuEntry[] {
  const isVideo = kind === "video";
  return PRODUCT_MENU.filter((item) => !(item.imageOnly === true && isVideo)).map((item) => {
    const isReference = item.id === "as-reference";
    const action = actions[item.id];
    return {
      id: item.id,
      label: isVideo && isReference ? "用作参考视频" : item.label,
      icon: item.icon,
      hint: action ? "" : item.hint,
      disabled: action === undefined,
      dividerBefore: item.dividerBefore === true,
      onSelect: () => {
        if (!action) return;
        onClose();
        action();
      },
    };
  });
}
