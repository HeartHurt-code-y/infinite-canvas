// 应用内更新的公开分发位置：GitHub Releases（仓库需保持 Public 以支持匿名下载）。
export const GITHUB_UPDATES_OWNER = "HeartHurt-code-y";
export const GITHUB_UPDATES_REPO = "infinite-canvas";
export const GITHUB_UPDATES_FEED_TAG = "updates";
export const GITHUB_FEATURE_CATALOG_ASSET_NAME = "feature-catalog.json";
export const GITHUB_RESOURCE_OBJECTS_TAG = "resource-objects";
export const GITHUB_MAC_DELTA_OBJECTS_TAG = "mac-delta-objects";

// 自建免费 Cloudflare Worker 反代域名（scripts/cf-worker-github-releases.mjs）。
export const GITHUB_UPDATES_WORKER_ORIGIN =
  "https://infinite-canvas-updates-proxy.fzy-ai-bp180.workers.dev";

export function githubReleaseTag(version) {
  const clean = String(version ?? "").trim().replace(/^v/, "");
  if (!clean) throw new Error("版本号不能为空");
  return `v${clean}`;
}

export function githubReleaseBaseUrl(
  tag,
  { owner = GITHUB_UPDATES_OWNER, repo = GITHUB_UPDATES_REPO } = {},
) {
  return `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}`;
}

export function githubFeedAssetName(channel) {
  return `${channel}-latest.json`;
}

export function githubFeedUrl(channel, options) {
  return `${githubReleaseBaseUrl(GITHUB_UPDATES_FEED_TAG, options)}/${githubFeedAssetName(channel)}`;
}

export function githubUpdaterEndpoints(
  channelTemplate = "{{target}}-{{arch}}",
  {
    owner = GITHUB_UPDATES_OWNER,
    repo = GITHUB_UPDATES_REPO,
    workerOrigin = GITHUB_UPDATES_WORKER_ORIGIN,
  } = {},
) {
  const direct = `https://github.com/${owner}/${repo}/releases/download/${GITHUB_UPDATES_FEED_TAG}/${channelTemplate}-latest.json`;
  if (!workerOrigin) return [direct];
  const origin = workerOrigin.replace(/\/+$/, "");
  const proxied = `${origin}/releases/download/${GITHUB_UPDATES_FEED_TAG}/${channelTemplate}-latest.json`;
  return [proxied, direct];
}

export function githubFeatureCatalogUrls({
  owner = GITHUB_UPDATES_OWNER,
  repo = GITHUB_UPDATES_REPO,
  workerOrigin = GITHUB_UPDATES_WORKER_ORIGIN,
  assetName = GITHUB_FEATURE_CATALOG_ASSET_NAME,
} = {}) {
  const direct = `https://github.com/${owner}/${repo}/releases/download/${GITHUB_UPDATES_FEED_TAG}/${assetName}`;
  if (!workerOrigin) return [direct];
  const origin = workerOrigin.replace(/\/+$/, "");
  const proxied = `${origin}/releases/download/${GITHUB_UPDATES_FEED_TAG}/${assetName}`;
  return [proxied, direct];
}

export function githubResourceObjectBaseUrl(options) {
  return `${githubReleaseBaseUrl(GITHUB_RESOURCE_OBJECTS_TAG, options)}/`;
}

export function githubMacDeltaObjectBaseUrl(options) {
  return `${githubReleaseBaseUrl(GITHUB_MAC_DELTA_OBJECTS_TAG, options)}/`;
}

export function githubResourceManifestAssetName(platform = "windows-x86_64") {
  return `resource-manifest-${platform}.json`;
}

export function githubResourceManifestUrl(version, platform = "windows-x86_64", options) {
  return `${githubReleaseBaseUrl(githubReleaseTag(version), options)}/${githubResourceManifestAssetName(platform)}`;
}

export function githubMacDeltaManifestAssetName(platform = "darwin-aarch64") {
  return `mac-delta-manifest-${platform}.json`;
}

export function githubMacDeltaManifestUrl(version, platform = "darwin-aarch64", options) {
  return `${githubReleaseBaseUrl(githubReleaseTag(version), options)}/${githubMacDeltaManifestAssetName(platform)}`;
}

/**
 * GitHub Releases 会自动清洗资产名中的非 ASCII 字符（如中文会变成 `.` 或被剥离），
 * 上传与生成 latest.json 时统一转为确定性纯 ASCII 名称，避免下载 404。
 */
export function githubAsciiAssetName(fileName) {
  return String(fileName)
    .replaceAll("无限画布", "infinite-canvas")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
