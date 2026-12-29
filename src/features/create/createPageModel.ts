/*
 * 生成页（完整原站式外壳）的纯逻辑层。
 *
 * 这一层只回答「页面上有哪些东西、它们怎么排」，不碰 React：
 *   1. 侧栏导航项与分区；
 *   2. 资产库的分类与来源映射（原站的页签 ↔ 本项目的素材库）；
 *   3. 记录流按天分组后的展示口径。
 *
 * 视觉与交互规格来自对原站 AI 创作页的实测（DOM + 计算样式 + CSS 分包），
 * 数值全部落在 tokens.css 的 `--color-create-*` / `--size-create-*` 令牌组里。
 * 数据层仍然走本项目自有 API，不复用被逆向方的任何端点或签名。
 */
import type { AssetItem, AssetKind, AssetLibrarySource } from "../workspace/workspaceModel";

/* ── 侧栏导航 ───────────────────────────────────────────────────────── */

export interface GenerateNavItem {
  readonly id: "create" | "skills" | "boards" | "tools" | "asset";
  readonly label: string;
}

export const CREATE_NAV_ITEMS: readonly GenerateNavItem[] = [
  { id: "create", label: "创作" },
  { id: "skills", label: "探索" },
  { id: "boards", label: "画布" },
  { id: "tools", label: "AI 工具" },
  { id: "asset", label: "资产和主体" },
];

/* ── 资产库分类 ─────────────────────────────────────────────────────── */

export type CreateAssetCategoryId = "all" | AssetKind;

export interface CreateAssetCategory {
  readonly id: CreateAssetCategoryId;
  readonly label: string;
}

/**
 * 资产库分类页签。
 *
 * 原站是「图片 / 视频 / 音频 / 文档 / 主体」。本项目的素材库只有三种媒体
 * （`AssetKind` = image | video | audio），没有文档与主体——所以这两个页签
 * 不出现，留着就是点了没反应。样式与原站完全一致，少的是没有落地的分类。
 */
export const CREATE_ASSET_CATEGORIES: readonly CreateAssetCategory[] = [
  { id: "all", label: "全部" },
  { id: "image", label: "图片" },
  { id: "video", label: "视频" },
  { id: "audio", label: "音频" },
];

/**
 * 资产来源。
 *
 * 原站的「我的 / 官方」是云端与本地的分野；本项目也有同一条分野，只是叫法不同：
 *   - local  本机 Base64 素材库（用户自己导入的）
 *   - cloud  已接入供应商的云端素材库
 * 这个映射是本页与本项目素材库对接的唯一入口。
 */
export type CreateAssetSource = AssetLibrarySource;

export interface CreateAssetSourceOption {
  readonly id: CreateAssetSource;
  readonly label: string;
}

export const CREATE_ASSET_SOURCES: readonly CreateAssetSourceOption[] = [
  { id: "local", label: "我的" },
  { id: "cloud", label: "官方" },
];

export function assetSourceLabel(source: CreateAssetSource): string {
  return CREATE_ASSET_SOURCES.find((option) => option.id === source)?.label ?? "全部";
}

/* ── 素材 → 参考素材 ───────────────────────────────────────────────── */

export function canReferenceCreateAsset(asset: AssetItem): boolean {
  return asset.source === "local" || asset.cloudStatus === "ready";
}

/**
 * 素材卡 → 生成请求里的参考素材。
 *
 * 云端素材必须带 `providerConnectionId`：后端要靠「供应商连接 + 素材 ID」去
 * 取媒体正文，只给素材 ID 会认不出是哪家的。本机 Base64 素材则只需要素材 ID。
 */
export function referenceFromAsset(asset: {
  readonly id: string;
  readonly kind: AssetKind;
  readonly name: string;
  readonly previewUrl?: string | null;
  readonly source?: AssetLibrarySource;
  readonly providerConnectionId?: string;
}): {
  readonly kind: "asset" | "local_base64_asset";
  readonly name: string;
  readonly mediaType: AssetKind;
  readonly assetId: string;
  readonly providerConnectionId?: string;
  readonly previewUrl?: string | null;
} {
  const isCloud = asset.source !== "local";
  return {
    kind: isCloud ? "asset" : "local_base64_asset",
    name: asset.name,
    mediaType: asset.kind,
    assetId: asset.id,
    ...(isCloud && asset.providerConnectionId
      ? { providerConnectionId: asset.providerConnectionId }
      : {}),
    previewUrl: asset.previewUrl ?? null,
  };
}

/* ── 记录流 ─────────────────────────────────────────────────────────── */

export type CreateRecordFacet = "image" | "video" | "audio" | "lip-sync" | "agent" | "motion" | "ultra-hd" | "frame-interpolation";
export interface CreateRecordFilter {
  readonly kinds: readonly CreateRecordFacet[];
  readonly edits: readonly CreateRecordFacet[];
  readonly favorite: boolean;
  readonly from: string;
  readonly to: string;
}
export const emptyRecordFilter: CreateRecordFilter = { kinds: [], edits: [], favorite: false, from: "", to: "" };

export function hasRecordFilter(filter: CreateRecordFilter): boolean {
  return Boolean(filter.kinds.length || filter.edits.length || filter.favorite || filter.from || filter.to);
}

export function localCalendarDay(timestamp: number): string {
  const date = new Date(timestamp);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(value => String(value).padStart(2, "0")).join("-");
}

/**
 * 记录流的媒体网格列数。
 *
 * 原站的图片记录是 4 列方阵（单格约 252×252，gap 2px），视频记录是 flex 换行
 * 的 16:9 宽幅（单格 50% 宽）。同一屏里两种网格不能混排，所以按记录的媒体
 * 类型分。
 */
export function recordMediaLayout(mediaType: string): "square" | "wide" {
  return mediaType === "video" ? "wide" : "square";
}
