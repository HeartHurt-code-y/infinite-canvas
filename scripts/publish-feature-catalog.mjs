// 将 shared/feature-catalog.json 校验后发布到 GitHub Releases 滚动 tag（updates）。
//
// 用法示例：
//   bun run feature-catalog:publish -- --dry-run
//   bun run feature-catalog:publish
//   bun scripts/publish-feature-catalog.mjs --file shared/feature-catalog.json
//
// 认证：优先读取 GITHUB_TOKEN / GH_TOKEN，未设置时自动尝试 `gh auth token`。
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as v from "valibot";
import {
  GITHUB_FEATURE_CATALOG_ASSET_NAME,
  GITHUB_UPDATES_FEED_TAG,
  GITHUB_UPDATES_OWNER,
  GITHUB_UPDATES_REPO,
  githubFeatureCatalogUrls,
} from "./github-updates-config.mjs";

const API_BASE = "https://api.github.com";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_FILE = path.join(ROOT, "shared", "feature-catalog.json");

const LocalizedTextSchema = v.union([
  v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(200)),
  v.object({
    zh: v.pipe(v.string(), v.minLength(1)),
    en: v.pipe(v.string(), v.minLength(1)),
    ko: v.optional(v.pipe(v.string(), v.minLength(1))),
    ja: v.optional(v.pipe(v.string(), v.minLength(1))),
  }),
]);

const BaseItemSchema = v.object({
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  label: LocalizedTextSchema,
  icon: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
  keywords: v.optional(v.pipe(v.array(LocalizedTextSchema), v.maxLength(20))),
  tags: v.optional(v.array(v.picklist(["vip", "new", "hot", "limitedFree"]))),
  badgeText: v.optional(LocalizedTextSchema),
  catalogHint: v.optional(LocalizedTextSchema),
  unavailable: v.optional(v.pipe(v.string(), v.maxLength(200))),
  flag: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
  flagInvert: v.optional(v.boolean()),
});

const LeafSchema = v.object({
  ...BaseItemSchema.entries,
  operationId: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
});

const GroupSchema = v.object({
  ...BaseItemSchema.entries,
  children: v.pipe(v.array(LeafSchema), v.minLength(1), v.maxLength(50)),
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

const ConfigSchema = v.object({
  schemaVersion: v.literal(1),
  revision: v.optional(v.pipe(v.string(), v.maxLength(100))),
  catalog: v.object({
    enabled: v.boolean(),
    sections: v.pipe(
      v.array(
        v.object({
          id: v.pipe(v.string(), v.minLength(1), v.maxLength(100)),
          title: LocalizedTextSchema,
          flag: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(100))),
          flagInvert: v.optional(v.boolean()),
          items: v.pipe(v.array(v.union([GroupSchema, LeafSchema])), v.maxLength(100)),
        }),
      ),
      v.maxLength(20),
    ),
    toolbarActions: v.optional(v.pipe(v.array(ToolbarActionSchema), v.maxLength(2))),
  }),
  flags: v.optional(
    v.record(
      v.string(),
      v.object({
        enabled: v.boolean(),
        rolloutBps: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(10_000))),
        minAppVersion: v.optional(v.pipe(v.string(), v.minLength(1), v.maxLength(40))),
        editions: v.optional(v.array(v.picklist(["online", "partner", "web"]))),
        overrides: v.optional(v.record(v.string(), v.boolean())),
      }),
    ),
  ),
});

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token?.startsWith("--")) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      options[key] = true;
    } else {
      options[key] = next;
      i += 1;
    }
  }
  return options;
}

function validateCatalog(raw) {
  const parsed = v.safeParse(ConfigSchema, raw);
  if (!parsed.success) {
    throw new Error(`配置 schema 校验失败：${JSON.stringify(parsed.issues.slice(0, 5), null, 2)}`);
  }
  const seenIds = new Set();
  const seenOps = new Set();
  for (const section of parsed.output.catalog.sections) {
    if (seenIds.has(section.id)) throw new Error(`重复的 section.id: ${section.id}`);
    seenIds.add(section.id);
    for (const item of section.items) {
      if (seenIds.has(item.id)) throw new Error(`重复的 item.id: ${item.id}`);
      seenIds.add(item.id);
      const leaves = "children" in item ? item.children : [item];
      for (const leaf of leaves) {
        if ("children" in item) {
          if (seenIds.has(leaf.id)) throw new Error(`重复的 child item.id: ${leaf.id}`);
          seenIds.add(leaf.id);
        }
        if (seenOps.has(leaf.operationId)) throw new Error(`重复的 operationId: ${leaf.operationId}`);
        seenOps.add(leaf.operationId);
      }
    }
  }
  for (const action of parsed.output.catalog.toolbarActions ?? []) {
    if (seenIds.has(action.id)) throw new Error(`重复的 toolbarAction.id: ${action.id}`);
    seenIds.add(action.id);
  }
  return { config: parsed.output, sectionCount: parsed.output.catalog.sections.length, opCount: seenOps.size };
}

function resolveGithubToken() {
  const fromEnv = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "").trim();
  if (fromEnv) return fromEnv;
  try {
    const token = execFileSync("gh", ["auth", "token"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    if (token) return token;
  } catch {
    // gh 未安装或未登录时走下方报错。
  }
  throw new Error("缺少 GitHub 凭据：请设置 GITHUB_TOKEN / GH_TOKEN 或先执行 `gh auth login`");
}

async function githubRequest(url, { method = "GET", token, headers = {}, body } = {}) {
  return fetch(url, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "infinite-canvas-feature-catalog-publisher",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body,
  });
}

async function ensureRelease({ owner, repo, tag, token }) {
  const getUrl = `${API_BASE}/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`;
  const existing = await githubRequest(getUrl, { token });
  if (existing.status === 200) return existing.json();
  if (existing.status !== 404) {
    throw new Error(`查询 Release(${tag}) 失败：HTTP ${existing.status} ${await existing.text()}`);
  }
  const created = await githubRequest(`${API_BASE}/repos/${owner}/${repo}/releases`, {
    method: "POST",
    token,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tag_name: tag,
      name: "Auto-Update Feeds",
      body: "Rolling Tauri updater manifests (`*-latest.json`) and remote feature catalog (`feature-catalog.json`).",
      draft: false,
      prerelease: false,
    }),
  });
  if (!created.ok) {
    throw new Error(`创建 Release(${tag}) 失败：HTTP ${created.status} ${await created.text()}`);
  }
  return created.json();
}

async function findAssetByName({ owner, repo, releaseId, assetName, token }) {
  for (let page = 1; page <= 20; page += 1) {
    const res = await githubRequest(
      `${API_BASE}/repos/${owner}/${repo}/releases/${releaseId}/assets?per_page=100&page=${page}`,
      { token },
    );
    if (!res.ok) throw new Error(`列举 Release 资产失败：HTTP ${res.status} ${await res.text()}`);
    const items = await res.json();
    const match = items.find((item) => item.name === assetName);
    if (match) return match;
    if (items.length < 100) break;
  }
  return null;
}

export async function publishFeatureCatalog(options = {}) {
  const owner = typeof options.owner === "string" ? options.owner : GITHUB_UPDATES_OWNER;
  const repo = typeof options.repo === "string" ? options.repo : GITHUB_UPDATES_REPO;
  const tag = typeof options.tag === "string" ? options.tag : GITHUB_UPDATES_FEED_TAG;
  const assetName =
    typeof options.asset === "string" ? options.asset : GITHUB_FEATURE_CATALOG_ASSET_NAME;
  const filePath = typeof options.file === "string" ? path.resolve(options.file) : DEFAULT_FILE;
  const dryRun = options["dry-run"] === true;

  const raw = JSON.parse(readFileSync(filePath, "utf8"));
  const { config, sectionCount, opCount } = validateCatalog(raw);
  const content = Buffer.from(`${JSON.stringify(config, null, 2)}\n`, "utf8");
  const urls = githubFeatureCatalogUrls({ owner, repo, assetName });

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          repo: `${owner}/${repo}`,
          tag,
          assetName,
          filePath,
          revision: config.revision ?? null,
          sectionCount,
          opCount,
          flagCount: Object.keys(config.flags ?? {}).length,
          bytes: content.byteLength,
          urls,
        },
        null,
        2,
      ),
    );
    return { config, urls };
  }

  const token = resolveGithubToken();
  const release = await ensureRelease({ owner, repo, tag, token });
  const existing = await findAssetByName({ owner, repo, releaseId: release.id, assetName, token });
  if (existing) {
    const delRes = await githubRequest(
      `${API_BASE}/repos/${owner}/${repo}/releases/assets/${existing.id}`,
      { method: "DELETE", token },
    );
    if (!delRes.ok && delRes.status !== 404) {
      throw new Error(`删除旧资产 ${assetName} 失败：HTTP ${delRes.status}`);
    }
  }
  const uploadBase = String(release.upload_url).replace(/\{[^}]*\}$/, "");
  const uploadRes = await githubRequest(`${uploadBase}?name=${encodeURIComponent(assetName)}`, {
    method: "POST",
    token,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(content.byteLength),
    },
    body: content,
  });
  if (!uploadRes.ok) {
    throw new Error(`上传 ${assetName} 失败：HTTP ${uploadRes.status} ${await uploadRes.text()}`);
  }
  const uploaded = await uploadRes.json();
  console.log(
    `[publish-feature-catalog] 已发布 ${assetName} (${config.revision ?? "no-revision"}，${sectionCount} 分区 / ${opCount} 项)：${uploaded.browser_download_url}`,
  );
  console.log(`[publish-feature-catalog] 客户端默认读取顺序：${urls.join(" -> ")}`);
  return { config, urls, uploadedUrl: uploaded.browser_download_url };
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  try {
    await publishFeatureCatalog(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`[publish-feature-catalog] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
