/**
 * 「全部功能」远端配置与确定性 AB 实验开关 Store（轻量静态 JSON 版）：
 * - 真源兜底：随包内置 shared/feature-catalog.json（首帧同步可用，零白屏）
 * - 两阶段 valibot 校验：先宽松剔除老客户端未知 icon/operationId 与空父级，再严格校验唯一性
 * - IDB 降级缓存：TTL 30 天，支持 ETag (If-None-Match / 304 续期) 与 30s 失败冷却
 * - 确定性 FNV-1a 哈希分桶 + 会话内快照锁定，无需独立实验平台
 * - 未配置远端 URL 时跳过网络请求，零无效流量与报错
 */
import { useEffect, useMemo, useSyncExternalStore } from "react";
import * as v from "valibot";
import bundledRawConfig from "../../../shared/feature-catalog.json";
import { isDesktopRuntime } from "../../lib/backend";
import {
  LOCAL_FEATURE_ICONS,
  LOCAL_FEATURE_OPERATIONS,
  type FeatureCard,
  type FeatureEntry,
  type FeatureLocalizedText,
} from "./canvasFeatureCatalog";
import { featureStateKvGet, featureStateKvSet } from "./canvasFeatureRecentStore";
import type { LibTVMediaIconName } from "./LibTVMediaIcon";

const REMOTE_CONFIG_URL_KEY = "canvas-remote-config-url";
const FLAGS_OVERRIDE_KEY = "canvas-feature-flags-override";
const DEVICE_ID_KEY = "canvas-feature-device-id";
const CACHE_KEY_PREFIX = "canvas-all-features:remote-config:";
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const RETRY_COOLDOWN_MS = 30_000;
const NOT_FOUND_COOLDOWN_MS = 5 * 60_000;
const FETCH_TIMEOUT_MS = 4_000;
// 与 scripts/github-updates-config.mjs 及 src-tauri/tauri.conf.json 保持一致：优先 Worker 反代，直链兜底。
const DEFAULT_FEATURE_CATALOG_URLS: readonly string[] = [
  "https://infinite-canvas-updates-proxy.fzy-ai-bp180.workers.dev/releases/download/updates/feature-catalog.json",
  "https://github.com/HeartHurt-code-y/infinite-canvas/releases/download/updates/feature-catalog.json",
];

export type AppEdition = "online" | "partner" | "web";

const LocalizedTextSchema = v.union([
  v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)),
  v.object({
    zh: v.pipe(v.string(), v.minLength(1)),
    en: v.pipe(v.string(), v.minLength(1)),
    ko: v.optional(v.pipe(v.string(), v.minLength(1))),
    ja: v.optional(v.pipe(v.string(), v.minLength(1))),
  }),
]);

const TagSchema = v.picklist(["vip", "new", "hot", "limitedFree"]);

const BaseItemSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  label: LocalizedTextSchema,
  icon: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  keywords: v.optional(v.pipe(v.array(LocalizedTextSchema), v.maxLength(20))),
  tags: v.optional(v.array(TagSchema)),
  badgeText: v.optional(LocalizedTextSchema),
  catalogHint: v.optional(LocalizedTextSchema),
  unavailable: v.optional(v.pipe(v.string(), v.maxLength(200))),
  flag: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  flagInvert: v.optional(v.boolean()),
});

const LooseLeafItemSchema = v.object({
  ...BaseItemSchema.entries,
  operationId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
});

const LooseGroupItemSchema = v.object({
  ...BaseItemSchema.entries,
  children: v.pipe(v.array(LooseLeafItemSchema), v.minLength(1), v.maxLength(50)),
});

const LooseItemSchema = v.union([LooseGroupItemSchema, LooseLeafItemSchema]);

const LooseSectionSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  title: LocalizedTextSchema,
  flag: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  flagInvert: v.optional(v.boolean()),
  items: v.pipe(v.array(LooseItemSchema), v.maxLength(100)),
});

const FlagRuleSchema = v.object({
  enabled: v.boolean(),
  rolloutBps: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10_000))),
  minAppVersion: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(40))),
  editions: v.optional(v.array(v.picklist(["online", "partner", "web"]))),
  overrides: v.optional(v.record(v.string(), v.boolean())),
});

const ToolbarActionSchema = v.object({
  id: v.picklist(["node.download", "node.preview"]),
  label: LocalizedTextSchema,
  icon: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  keywords: v.optional(v.pipe(v.array(LocalizedTextSchema), v.maxLength(20))),
  unavailable: v.optional(v.pipe(v.string(), v.maxLength(200))),
  flag: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  flagInvert: v.optional(v.boolean()),
});

const ToolbarMediaBucketsSchema = v.object({
  image: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(100))), v.maxLength(10))),
  video: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(100))), v.maxLength(10))),
  audio: v.optional(v.pipe(v.array(v.pipe(v.string(), v.minLength(1), v.maxLength(100))), v.maxLength(10))),
});

const LooseConfigSchema = v.object({
  schemaVersion: v.literal(1),
  revision: v.optional(v.pipe(v.string(), v.maxLength(100))),
  catalog: v.object({
    enabled: v.boolean(),
    toolbarPromotions: v.optional(ToolbarMediaBucketsSchema),
    toolbarQuickActions: v.optional(ToolbarMediaBucketsSchema),
    toolbarDefaults: v.optional(ToolbarMediaBucketsSchema),
    sections: v.pipe(v.array(LooseSectionSchema), v.maxLength(20)),
    toolbarActions: v.optional(v.pipe(v.array(ToolbarActionSchema), v.maxLength(2))),
  }),
  flags: v.optional(v.record(v.string(), FlagRuleSchema)),
});

export type RemoteFlagRule = v.InferOutput<typeof FlagRuleSchema>;
export type RemoteLeafItem = v.InferOutput<typeof LooseLeafItemSchema>;
export type RemoteGroupItem = v.InferOutput<typeof LooseGroupItemSchema>;
export type RemoteSection = v.InferOutput<typeof LooseSectionSchema>;
export type RemoteToolbarAction = v.InferOutput<typeof ToolbarActionSchema>;
export type RemoteFeatureConfig = v.InferOutput<typeof LooseConfigSchema>;

interface CachedConfigRecord {
  readonly config: unknown;
  readonly etag?: string;
  readonly updatedAt: number;
}

export interface HydratedFeatureSection {
  readonly id: string;
  readonly label: string;
  readonly cards: readonly FeatureCard[];
}

export interface HydratedToolbarAction {
  readonly id: "node.download" | "node.preview";
  readonly label: string;
  readonly icon: LibTVMediaIconName;
  readonly unavailable?: string;
}

export interface HydratedFeatureCatalog {
  readonly enabled: boolean;
  readonly revision: string;
  readonly sections: readonly HydratedFeatureSection[];
  readonly toolbarActions: readonly HydratedToolbarAction[];
}

export interface FeatureRuntimeContext {
  readonly appVersion?: string;
  readonly edition: AppEdition;
}

function resolveText(value: FeatureLocalizedText, locale?: string): string {
  if (typeof value === "string") return value;
  const tag = (locale ?? (typeof navigator === "undefined" ? "zh" : navigator.language)).toLowerCase().split("-")[0];
  if (tag === "zh") return value.zh;
  if (tag === "ko") return value.ko ?? value.en;
  if (tag === "ja") return value.ja ?? value.en;
  return value.en;
}

/**
 * 两阶段校验（对齐 LibTV 709880）：
 * 1. 宽松结构解析并剔除老客户端未知 icon / operationId 与空父级（向后兼容）；
 * 2. 严格唯一性校验（section.id / item.id / operationId 全局唯一），冲突则整份拒绝。
 */
export function parseRemoteFeatureConfig(raw: unknown): RemoteFeatureConfig | null {
  const parsed = v.safeParse(LooseConfigSchema, raw);
  if (!parsed.success) return null;

  const filteredSections: RemoteSection[] = [];
  for (const section of parsed.output.catalog.sections) {
    const filteredItems: (RemoteLeafItem | RemoteGroupItem)[] = [];
    for (const item of section.items) {
      if (!LOCAL_FEATURE_ICONS.has(item.icon)) continue;
      if ("children" in item) {
        const validChildren = item.children.filter(
          (child) => LOCAL_FEATURE_ICONS.has(child.icon) && LOCAL_FEATURE_OPERATIONS.has(child.operationId),
        );
        if (validChildren.length) filteredItems.push({ ...item, children: validChildren });
      } else if (LOCAL_FEATURE_OPERATIONS.has(item.operationId)) {
        filteredItems.push(item);
      }
    }
    if (filteredItems.length) filteredSections.push({ ...section, items: filteredItems });
  }

  const filteredToolbarActions = (parsed.output.catalog.toolbarActions ?? []).filter(
    (action) => LOCAL_FEATURE_ICONS.has(action.icon),
  );

  const seenIds = new Set<string>();
  const seenOps = new Set<string>();
  for (const section of filteredSections) {
    if (seenIds.has(section.id)) return null;
    seenIds.add(section.id);
    for (const item of section.items) {
      if (seenIds.has(item.id)) return null;
      seenIds.add(item.id);
      const leaves = "children" in item ? item.children : [item];
      for (const leaf of leaves) {
        if ("children" in item) {
          if (seenIds.has(leaf.id)) return null;
          seenIds.add(leaf.id);
        }
        if (seenOps.has(leaf.operationId)) return null;
        seenOps.add(leaf.operationId);
      }
    }
  }
  for (const action of filteredToolbarActions) {
    if (seenIds.has(action.id)) return null;
    seenIds.add(action.id);
  }

  return {
    schemaVersion: 1,
    ...(parsed.output.revision !== undefined ? { revision: parsed.output.revision } : {}),
    catalog: {
      enabled: parsed.output.catalog.enabled,
      ...(parsed.output.catalog.toolbarPromotions !== undefined ? { toolbarPromotions: parsed.output.catalog.toolbarPromotions } : {}),
      ...(parsed.output.catalog.toolbarQuickActions !== undefined ? { toolbarQuickActions: parsed.output.catalog.toolbarQuickActions } : {}),
      ...(parsed.output.catalog.toolbarDefaults !== undefined ? { toolbarDefaults: parsed.output.catalog.toolbarDefaults } : {}),
      sections: filteredSections,
      ...(filteredToolbarActions.length ? { toolbarActions: filteredToolbarActions } : {}),
    },
    ...(parsed.output.flags !== undefined ? { flags: parsed.output.flags } : {}),
  };
}

/** 确定性 32 位 FNV-1a 万分比分桶（0..9999）。 */
export function bucketFlagBps(flagKey: string, seed: string): number {
  let hash = 2166136261;
  const input = `${flagKey}:${seed}`;
  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 16777619);
  }
  return (hash >>> 0) % 10_000;
}

function compareSemver(current: string, minimum: string): number {
  const parse = (raw: string) =>
    raw
      .trim()
      .replace(/^v/i, "")
      .split(/[+-]/)[0]
      ?.split(".")
      .map((part) => {
        const value = Number.parseInt(part, 10);
        return Number.isFinite(value) ? value : 0;
      }) ?? [];
  const a = parse(current);
  const b = parse(minimum);
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

function readStableDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing.trim();
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return "ephemeral-device";
  }
}

function readDebugFlagOverrides(): Readonly<Record<string, boolean>> {
  try {
    const raw = localStorage.getItem(FLAGS_OVERRIDE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") out[key] = value;
    }
    return out;
  } catch {
    return {};
  }
}

export function normalizeRemoteConfigUrl(raw: string | undefined | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const isHttps = url.protocol === "https:";
    const isLoopbackHttp =
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]");
    return isHttps || isLoopbackHttp ? url.toString() : null;
  } catch {
    return null;
  }
}

function parseUrlList(raw: string | undefined | null): readonly string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((item) => normalizeRemoteConfigUrl(item))
    .filter((item): item is string => item !== null);
}

function resolveConfiguredUrls(): readonly string[] {
  try {
    const fromStorage = parseUrlList(localStorage.getItem(REMOTE_CONFIG_URL_KEY));
    if (fromStorage.length) return fromStorage;
  } catch {
    // Storage may be blocked.
  }
  const injected = (globalThis as { readonly __CANVAS_FEATURE_CATALOG_URL__?: unknown })
    .__CANVAS_FEATURE_CATALOG_URL__;
  if (typeof injected === "string") {
    const fromBuild = parseUrlList(injected);
    if (fromBuild.length) return fromBuild;
  }
  return DEFAULT_FEATURE_CATALOG_URLS;
}

const BUNDLED_CONFIG: RemoteFeatureConfig = (() => {
  const parsed = parseRemoteFeatureConfig(bundledRawConfig);
  if (!parsed) throw new Error("[canvasFeatureRemoteConfig] 内置 shared/feature-catalog.json 校验失败");
  return parsed;
})();

let currentConfig: RemoteFeatureConfig = BUNDLED_CONFIG;
let currentSource: "bundled" | "cache" | "remote" = "bundled";
let currentEtag: string | undefined;
let started = false;
let inFlight: Promise<void> | null = null;
let retryAfter = 0;
let runtimeContext: FeatureRuntimeContext = {
  edition: isDesktopRuntime() ? "online" : "web",
};
let appVersionProbeStarted = false;
const listeners = new Set<() => void>();
const sessionFlagCache = new Map<string, boolean>();
let stableDeviceId: string | null = null;

function notify() {
  for (const listener of listeners) listener();
}

function getDeviceId(): string {
  if (!stableDeviceId) stableDeviceId = readStableDeviceId();
  return stableDeviceId;
}

function ensureAppVersion() {
  if (appVersionProbeStarted || !isDesktopRuntime()) return;
  appVersionProbeStarted = true;
  import("@tauri-apps/api/app")
    .then(({ getVersion }) => getVersion())
    .then((version) => {
      if (version && version !== runtimeContext.appVersion) {
        runtimeContext = { ...runtimeContext, appVersion: version };
        notify();
      }
    })
    .catch(() => {
      // 版本探测失败时保持 minAppVersion 规则回退 false
    });
}

function evaluateFlagFromConfig(
  config: RemoteFeatureConfig,
  flagKey: string,
  context: FeatureRuntimeContext,
): { readonly value: boolean; readonly cacheable: boolean } {
  const debugOverrides = readDebugFlagOverrides();
  const debugValue = debugOverrides[flagKey];
  if (debugValue !== undefined) return { value: debugValue, cacheable: true };

  const rule = config.flags?.[flagKey];
  if (!rule || !rule.enabled) return { value: false, cacheable: true };

  const deviceId = getDeviceId();
  const deviceOverride = rule.overrides?.[deviceId];
  if (deviceOverride !== undefined) return { value: deviceOverride, cacheable: true };
  if (process.env.NODE_ENV !== "production") {
    const devOverride = rule.overrides?.["dev"];
    if (devOverride !== undefined) return { value: devOverride, cacheable: true };
  }

  if (rule.editions && rule.editions.length > 0 && !rule.editions.includes(context.edition)) {
    return { value: false, cacheable: true };
  }
  if (rule.minAppVersion) {
    if (!context.appVersion) return { value: false, cacheable: !isDesktopRuntime() };
    if (compareSemver(context.appVersion, rule.minAppVersion) < 0) return { value: false, cacheable: true };
  }
  const rolloutBps = rule.rolloutBps ?? 10_000;
  if (rolloutBps <= 0) return { value: false, cacheable: true };
  if (rolloutBps >= 10_000) return { value: true, cacheable: true };
  return { value: bucketFlagBps(flagKey, deviceId) < rolloutBps, cacheable: true };
}

/** 会话内快照锁定：同一窗口生命周期内每个 flagKey 只评估一次（待桌面版本号就绪后才锁定 minAppVersion 规则）。 */
export function isFeatureFlagEnabled(flagKey: string): boolean {
  const cached = sessionFlagCache.get(flagKey);
  if (cached !== undefined) return cached;
  const { value, cacheable } = evaluateFlagFromConfig(currentConfig, flagKey, runtimeContext);
  if (cacheable) sessionFlagCache.set(flagKey, value);
  return value;
}

function matchesFlag(
  item: { readonly flag?: string | undefined; readonly flagInvert?: boolean | undefined },
  evalFlag: (key: string) => boolean,
): boolean {
  if (!item.flag) return true;
  const active = evalFlag(item.flag);
  return item.flagInvert ? !active : active;
}

function hydrateEntry(item: RemoteLeafItem): FeatureEntry | null {
  const binding = LOCAL_FEATURE_OPERATIONS.get(item.operationId);
  if (!binding) return null;
  return {
    label: resolveText(item.label),
    icon: item.icon as LibTVMediaIconName,
    ...(binding.recentLabels !== undefined ? { recentLabels: binding.recentLabels } : {}),
    ...(item.keywords !== undefined ? { keywords: item.keywords } : {}),
    ...(item.tags !== undefined
      ? { tags: item.tags, ...(item.tags.includes("new") ? { newFeature: true } : {}) }
      : {}),
    ...(item.badgeText !== undefined ? { badgeText: item.badgeText } : {}),
    ...(item.catalogHint !== undefined ? { catalogHint: item.catalogHint } : {}),
    ...(binding.action !== undefined ? { action: binding.action } : {}),
    ...(binding.utility !== undefined ? { utility: binding.utility } : {}),
    ...(item.unavailable !== undefined ? { unavailable: item.unavailable } : {}),
  };
}

export function hydrateFeatureCatalog(
  config: RemoteFeatureConfig,
  evalFlag: (key: string) => boolean = isFeatureFlagEnabled,
): HydratedFeatureCatalog {
  if (!config.catalog.enabled) {
    return { enabled: false, revision: config.revision ?? "bundled", sections: [], toolbarActions: [] };
  }
  const sections: HydratedFeatureSection[] = [];
  for (const section of config.catalog.sections) {
    if (!matchesFlag(section, evalFlag)) continue;
    const cards: FeatureCard[] = [];
    for (const item of section.items) {
      if (!matchesFlag(item, evalFlag)) continue;
      if ("children" in item) {
        const children: FeatureEntry[] = [];
        for (const child of item.children) {
          if (!matchesFlag(child, evalFlag)) continue;
          const entry = hydrateEntry(child);
          if (entry) children.push(entry);
        }
        if (!children.length) continue;
        cards.push({
          label: resolveText(item.label),
          icon: item.icon as LibTVMediaIconName,
          children,
          ...(item.keywords !== undefined ? { keywords: item.keywords } : {}),
          ...(item.tags !== undefined
            ? { tags: item.tags, ...(item.tags.includes("new") ? { newFeature: true } : {}) }
            : {}),
          ...(item.badgeText !== undefined ? { badgeText: item.badgeText } : {}),
          ...(item.catalogHint !== undefined ? { catalogHint: item.catalogHint } : {}),
          ...(item.unavailable !== undefined ? { unavailable: item.unavailable } : {}),
        });
      } else {
        const entry = hydrateEntry(item);
        if (entry) cards.push({ ...entry, icon: item.icon as LibTVMediaIconName });
      }
    }
    if (cards.length) {
      sections.push({ id: section.id, label: resolveText(section.title), cards });
    }
  }
  const toolbarActions: HydratedToolbarAction[] = [];
  for (const action of config.catalog.toolbarActions ?? []) {
    if (!matchesFlag(action, evalFlag)) continue;
    toolbarActions.push({
      id: action.id,
      label: resolveText(action.label),
      icon: action.icon as LibTVMediaIconName,
      ...(action.unavailable !== undefined ? { unavailable: action.unavailable } : {}),
    });
  }
  return {
    enabled: true,
    revision: config.revision ?? "bundled",
    sections,
    toolbarActions,
  };
}

export function setFeatureRuntimeContext(next: Partial<FeatureRuntimeContext>) {
  runtimeContext = {
    edition: next.edition ?? runtimeContext.edition,
    ...(next.appVersion !== undefined ? { appVersion: next.appVersion } : runtimeContext.appVersion !== undefined ? { appVersion: runtimeContext.appVersion } : {}),
  };
}

async function fetchRemoteUpdate(urls: readonly string[], force = false): Promise<void> {
  if (!force && Date.now() < retryAfter) return;
  const primaryUrl = urls[0];
  if (!primaryUrl) return;
  const cacheKey = `${CACHE_KEY_PREFIX}${primaryUrl}`;

  if (currentSource === "bundled") {
    const cached = await featureStateKvGet<CachedConfigRecord>(cacheKey);
    if (cached && typeof cached.updatedAt === "number" && Date.now() - cached.updatedAt <= CACHE_TTL_MS) {
      const validated = parseRemoteFeatureConfig(cached.config);
      if (validated) {
        currentConfig = validated;
        currentSource = "cache";
        currentEtag = cached.etag;
        notify();
      }
    }
  }

  let allNotFound = true;
  let lastError: unknown;
  for (const url of urls) {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (currentEtag && !force) headers["If-None-Match"] = currentEtag;

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(url, { headers, signal: controller.signal, cache: "no-store" });
      if (response.status === 304) {
        retryAfter = 0;
        await featureStateKvSet<CachedConfigRecord>(cacheKey, {
          config: currentConfig,
          ...(currentEtag !== undefined ? { etag: currentEtag } : {}),
          updatedAt: Date.now(),
        });
        return;
      }
      if (response.status === 404) {
        lastError = new Error(`HTTP 404 (${url})`);
        continue;
      }
      allNotFound = false;
      if (!response.ok) throw new Error(`HTTP ${response.status} (${url})`);
      const raw: unknown = await response.json();
      const validated = parseRemoteFeatureConfig(raw);
      if (!validated) throw new Error(`invalid remote feature catalog (${url})`);
      const nextEtag = response.headers.get("etag") ?? undefined;
      const unchanged =
        currentSource !== "bundled" &&
        validated.revision === currentConfig.revision &&
        JSON.stringify(validated) === JSON.stringify(currentConfig);
      currentConfig = unchanged ? currentConfig : validated;
      currentSource = "remote";
      currentEtag = nextEtag;
      retryAfter = 0;
      if (!unchanged) notify();
      await featureStateKvSet<CachedConfigRecord>(cacheKey, {
        config: currentConfig,
        ...(nextEtag !== undefined ? { etag: nextEtag } : {}),
        updatedAt: Date.now(),
      });
      return;
    } catch (error) {
      allNotFound = false;
      lastError = error;
    } finally {
      window.clearTimeout(timeout);
    }
  }

  retryAfter = Date.now() + (allNotFound ? NOT_FOUND_COOLDOWN_MS : RETRY_COOLDOWN_MS);
  if (allNotFound) {
    console.info("[canvasFeatureRemoteConfig] 远端目录尚未发布（404），继续使用当前本地目录");
  } else {
    console.warn("[canvasFeatureRemoteConfig] 远端目录读取失败，继续使用当前有效目录", lastError);
  }
}

export function startRemoteFeatureCatalogSync(force = false): Promise<void> {
  const urls = resolveConfiguredUrls();
  if (!urls.length) return Promise.resolve();
  if (!force && started && Date.now() < retryAfter) return Promise.resolve();
  started = true;
  if (inFlight) return inFlight;
  const task = fetchRemoteUpdate(urls, force).finally(() => {
    if (inFlight === task) inFlight = null;
  });
  inFlight = task;
  return task;
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => currentConfig;
const getServerSnapshot = () => BUNDLED_CONFIG;

export function useRemoteFeatureCatalog(): HydratedFeatureCatalog {
  const config = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => {
    ensureAppVersion();
    void startRemoteFeatureCatalogSync();
  }, []);
  return useMemo(() => hydrateFeatureCatalog(config, isFeatureFlagEnabled), [config]);
}

export function useFeatureFlag(flagKey: string): boolean {
  useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  useEffect(() => {
    ensureAppVersion();
    void startRemoteFeatureCatalogSync();
  }, []);
  return isFeatureFlagEnabled(flagKey);
}
