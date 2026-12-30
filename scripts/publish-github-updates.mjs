// 把已签名的 updater 产物、资源热补丁对象、macOS 差分对象与 latest.json 发布到 GitHub Releases。
//
// 用法示例：
//   bun run update:publish -- --bundle-dir src-tauri/target/release/bundle
//   bun run update:publish:online -- --bundle-dir .cache/tauri-editions/online/windows-x86_64
//   bun scripts/publish-github-updates.mjs --dry-run
//
// 认证：优先读取 GITHUB_TOKEN / GH_TOKEN，未设置时自动尝试 `gh auth token`。
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  GITHUB_MAC_DELTA_OBJECTS_TAG,
  GITHUB_RESOURCE_OBJECTS_TAG,
  GITHUB_UPDATES_FEED_TAG,
  GITHUB_UPDATES_OWNER,
  GITHUB_UPDATES_REPO,
  githubAsciiAssetName,
  githubFeedAssetName,
  githubMacDeltaManifestAssetName,
  githubMacDeltaManifestUrl,
  githubReleaseBaseUrl,
  githubReleaseTag,
  githubResourceManifestAssetName,
  githubResourceManifestUrl,
} from "./github-updates-config.mjs";
import {
  DEFAULT_BUNDLE_DIR,
  buildLatestManifest,
  collectUpdaterPlatforms,
  defaultPlatform,
  parseArgs,
  readAppVersion,
} from "./write-latest-json.mjs";

const API_BASE = "https://api.github.com";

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
  const response = await fetch(url, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "infinite-canvas-updater-publisher",
      "x-github-api-version": "2022-11-28",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body,
  });
  return response;
}

async function ensureRelease({ owner, repo, tag, name, body, token }) {
  const getUrl = `${API_BASE}/repos/${owner}/${repo}/releases/tags/${encodeURIComponent(tag)}`;
  const existing = await githubRequest(getUrl, { token });
  if (existing.status === 200) {
    return existing.json();
  }
  if (existing.status !== 404) {
    throw new Error(`查询 Release(${tag}) 失败：HTTP ${existing.status} ${await existing.text()}`);
  }
  const created = await githubRequest(`${API_BASE}/repos/${owner}/${repo}/releases`, {
    method: "POST",
    token,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      tag_name: tag,
      name: name ?? tag,
      body: body ?? `Automated release for ${tag}`,
      draft: false,
      prerelease: false,
    }),
  });
  if (!created.ok) {
    // Windows 与 macOS 并行发布同一 versionTag 时可能同时触发创建，422 时回查即可。
    if (created.status === 422) {
      const retry = await githubRequest(getUrl, { token });
      if (retry.status === 200) return retry.json();
    }
    throw new Error(`创建 Release(${tag}) 失败：HTTP ${created.status} ${await created.text()}`);
  }
  return created.json();
}

async function listReleaseAssets({ owner, repo, releaseId, token }) {
  /** @type {Map<string, { id: number, name: string, size: number, browser_download_url: string }>} */
  const assets = new Map();
  for (let page = 1; page <= 20; page += 1) {
    const res = await githubRequest(
      `${API_BASE}/repos/${owner}/${repo}/releases/${releaseId}/assets?per_page=100&page=${page}`,
      { token },
    );
    if (!res.ok) {
      throw new Error(`列举 Release 资产失败：HTTP ${res.status} ${await res.text()}`);
    }
    const items = await res.json();
    for (const item of items) {
      assets.set(item.name, item);
    }
    if (items.length < 100) break;
  }
  return assets;
}

async function uploadAsset({
  owner,
  repo,
  release,
  existingAssets,
  assetName,
  content,
  localPath,
  contentType = "application/octet-stream",
  overwrite = true,
}) {
  const existing = existingAssets.get(assetName);
  if (existing && !overwrite) {
    return { skipped: true, url: existing.browser_download_url };
  }
  // 大文件优先通过 `gh release upload --clobber` 流式上传（带重试），避免 Bun fetch 大请求体触发 ECONNRESET。
  if (localPath && existsSync(localPath)) {
    const tmpDir = path.join(os.tmpdir(), `ic-gh-upload-${process.pid}`);
    mkdirSync(tmpDir, { recursive: true });
    const stagedPath = path.join(tmpDir, assetName);
    try {
      copyFileSync(localPath, stagedPath);
      const tag = String(release.tag_name);
      let lastErr;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          execFileSync(
            "gh",
            [
              "release",
              "upload",
              tag,
              stagedPath,
              "--repo",
              `${owner}/${repo}`,
              ...(overwrite ? ["--clobber"] : []),
            ],
            { stdio: "inherit", windowsHide: true },
          );
          const refreshed = await listReleaseAssets({
            owner,
            repo,
            releaseId: release.id,
            token: release._token,
          });
          const uploaded = refreshed.get(assetName);
          if (uploaded) {
            existingAssets.set(assetName, uploaded);
            return { skipped: false, url: uploaded.browser_download_url };
          }
          return {
            skipped: false,
            url: `https://github.com/${owner}/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`,
          };
        } catch (err) {
          lastErr = err;
          if (attempt < 3) {
            console.warn(
              `[publish-github] gh 上传 ${assetName} 第 ${attempt} 次失败，${attempt * 3}s 后重试...`,
            );
            await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
          }
        }
      }
      throw lastErr;
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  if (existing && overwrite) {
    const delRes = await githubRequest(
      `${API_BASE}/repos/${owner}/${repo}/releases/assets/${existing.id}`,
      { method: "DELETE", token: release._token },
    );
    if (!delRes.ok && delRes.status !== 404) {
      throw new Error(`删除旧资产 ${assetName} 失败：HTTP ${delRes.status}`);
    }
  }
  const uploadBase = String(release.upload_url).replace(/\{[^}]*\}$/, "");
  const uploadUrl = `${uploadBase}?name=${encodeURIComponent(assetName)}`;
  const res = await githubRequest(uploadUrl, {
    method: "POST",
    token: release._token,
    headers: {
      "content-type": contentType,
      "content-length": String(content.byteLength),
    },
    body: content,
  });
  if (!res.ok) {
    throw new Error(`上传资产 ${assetName} 失败：HTTP ${res.status} ${await res.text()}`);
  }
  const uploaded = await res.json();
  existingAssets.set(assetName, uploaded);
  return { skipped: false, url: uploaded.browser_download_url };
}

async function uploadContentAddressedObjects({
  owner,
  repo,
  tag,
  dir,
  token,
  dryRun,
  label,
}) {
  if (!dir || !existsSync(dir)) return { total: 0, uploaded: 0, skipped: 0 };
  const files = readdirSync(dir).filter((name) => /^[a-f0-9]{64}$/.test(name));
  if (files.length === 0) return { total: 0, uploaded: 0, skipped: 0 };
  if (dryRun) {
    console.log(`[publish-github] [dry-run] ${label}: 将检查并去重上传 ${files.length} 个对象到 ${tag}`);
    return { total: files.length, uploaded: files.length, skipped: 0 };
  }
  const release = await ensureRelease({
    owner,
    repo,
    tag,
    name: `${label} (${tag})`,
    body: `Content-addressed objects for ${label}. Do not delete.`,
    token,
  });
  release._token = token;
  const existingAssets = await listReleaseAssets({ owner, repo, releaseId: release.id, token });
  let uploaded = 0;
  let skipped = 0;
  for (const sha256 of files) {
    const filePath = path.join(dir, sha256);
    if (!statSync(filePath).isFile()) continue;
    const result = await uploadAsset({
      owner,
      repo,
      release,
      existingAssets,
      assetName: sha256,
      localPath: filePath,
      overwrite: false,
    });
    if (result.skipped) skipped += 1;
    else uploaded += 1;
  }
  console.log(
    `[publish-github] ${label}(${tag}): 共 ${files.length} 个对象，新上传 ${uploaded}，已存在跳过 ${skipped}`,
  );
  return { total: files.length, uploaded, skipped };
}

function collectArtifactFiles(bundleDir, version) {
  /** @type {{ localPath: string, assetName: string, contentType: string }[]} */
  const items = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
        continue;
      }
      const lower = entry.toLowerCase();
      if (lower === "install-macos.sh") {
        items.push({
          localPath: full,
          assetName: "install-macos.sh",
          contentType: "text/x-shellscript; charset=utf-8",
        });
        continue;
      }
      const isUpdaterAsset =
        lower.endsWith(".app.tar.gz") ||
        lower.endsWith(".app.tar.gz.sig") ||
        lower.endsWith("-setup.exe") ||
        lower.endsWith("-setup.exe.sig") ||
        lower.endsWith("-setup.nsis.exe") ||
        lower.endsWith("-setup.nsis.exe.sig") ||
        lower.endsWith(".appimage") ||
        lower.endsWith(".appimage.sig") ||
        lower.endsWith(".dmg") ||
        lower.endsWith(".pkg");
      if (!isUpdaterAsset) continue;
      if (version && !entry.includes(`_${version}_`)) continue;
      items.push({
        localPath: full,
        assetName: githubAsciiAssetName(entry),
        contentType: lower.endsWith(".sig") ? "text/plain; charset=utf-8" : "application/octet-stream",
      });
    }
  };
  walk(bundleDir);
  return items;
}

export async function publishGithubUpdates(options = {}) {
  const owner = typeof options.owner === "string" ? options.owner : GITHUB_UPDATES_OWNER;
  const repo = typeof options.repo === "string" ? options.repo : GITHUB_UPDATES_REPO;
  const version = typeof options.version === "string" ? options.version : readAppVersion();
  const platform = typeof options.platform === "string" ? options.platform : defaultPlatform();
  const isOnline = options.online === true;
  const channel =
    typeof options.channel === "string"
      ? options.channel
      : isOnline
        ? `${platform}-online`
        : platform;
  const bundleDir =
    typeof options["bundle-dir"] === "string" ? options["bundle-dir"] : DEFAULT_BUNDLE_DIR;
  const notes = typeof options.notes === "string" ? options.notes : "";
  const dryRun = options["dry-run"] === true;
  const versionTag = githubReleaseTag(version);
  const versionBaseUrl = githubReleaseBaseUrl(versionTag, { owner, repo });

  const platforms = collectUpdaterPlatforms(bundleDir, {
    baseUrl: versionBaseUrl,
    fallbackPlatform: platform,
    version,
    asciiAssetNames: true,
  });
  if (Object.keys(platforms).length === 0) {
    throw new Error(`在 ${bundleDir} 中未找到 ${version} 的已签名 updater 产物`);
  }

  // 可选：附带 Windows 差分升级包（同时上传全量 setup.exe 供新装与自动回退，但更新清单指向更小的 upgrade.exe）
  const windowsUpgradeExePath =
    typeof options["windows-upgrade-exe"] === "string" ? options["windows-upgrade-exe"] : null;
  /** @type {{ localPath: string, assetName: string, contentType: string }[]} */
  const extraArtifactFiles = [];
  if (windowsUpgradeExePath) {
    const upgradeSigPath = `${windowsUpgradeExePath}.sig`;
    if (!existsSync(windowsUpgradeExePath) || !existsSync(upgradeSigPath)) {
      throw new Error(`缺少 Windows 差分升级包或其签名：${windowsUpgradeExePath}`);
    }
    const upgradeAssetName = githubAsciiAssetName(path.basename(windowsUpgradeExePath));
    const upgradeSig = readFileSync(upgradeSigPath, "utf8").trim();
    if (!upgradeSig) {
      throw new Error(`Windows 差分升级包签名为空：${upgradeSigPath}`);
    }
    if (!upgradeAssetName.includes(`_${version}_`)) {
      throw new Error(`Windows 差分升级包版本号与 ${version} 不匹配：${upgradeAssetName}`);
    }
    platforms["windows-x86_64"] = {
      url: `${versionBaseUrl}/${encodeURIComponent(upgradeAssetName)}`,
      signature: upgradeSig,
    };
    extraArtifactFiles.push(
      {
        localPath: windowsUpgradeExePath,
        assetName: upgradeAssetName,
        contentType: "application/octet-stream",
      },
      {
        localPath: upgradeSigPath,
        assetName: `${upgradeAssetName}.sig`,
        contentType: "text/plain; charset=utf-8",
      },
    );
  }

  let resourceManifest;
  const resourceManifestPath =
    typeof options["resource-manifest"] === "string" ? options["resource-manifest"] : null;
  if (resourceManifestPath) {
    const sigPath = `${resourceManifestPath}.sig`;
    if (!existsSync(resourceManifestPath) || !existsSync(sigPath)) {
      throw new Error(`缺少资源清单或其签名文件：${resourceManifestPath}`);
    }
    resourceManifest = {
      url: githubResourceManifestUrl(version, platform, { owner, repo }),
      signature: readFileSync(sigPath, "utf8").trim(),
    };
  }

  let macDeltaManifest;
  const macDeltaManifestPath =
    typeof options["mac-delta-manifest"] === "string" ? options["mac-delta-manifest"] : null;
  if (macDeltaManifestPath) {
    const sigPath = `${macDeltaManifestPath}.sig`;
    if (!existsSync(macDeltaManifestPath) || !existsSync(sigPath)) {
      throw new Error(`缺少 macOS 差分清单或其签名文件：${macDeltaManifestPath}`);
    }
    macDeltaManifest = {
      url: githubMacDeltaManifestUrl(version, platform, { owner, repo }),
      signature: readFileSync(sigPath, "utf8").trim(),
    };
  }

  const manifest = buildLatestManifest({
    version,
    notes,
    platforms,
    resourceManifest,
    macDeltaManifest,
  });
  const feedAssetName = githubFeedAssetName(channel);
  const artifactFiles = [...collectArtifactFiles(bundleDir, version), ...extraArtifactFiles];

  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          repo: `${owner}/${repo}`,
          versionTag,
          feedTag: GITHUB_UPDATES_FEED_TAG,
          feedAssetName,
          artifacts: artifactFiles.map((item) => ({
            localPath: item.localPath,
            assetName: item.assetName,
          })),
          manifest,
        },
        null,
        2,
      ),
    );
    return { manifest, versionTag, feedAssetName };
  }

  const token = resolveGithubToken();

  // 1. 先上传内容寻址对象池（去重，避免清单指向尚未就绪的对象）。
  if (typeof options["resource-objects-dir"] === "string") {
    await uploadContentAddressedObjects({
      owner,
      repo,
      tag: GITHUB_RESOURCE_OBJECTS_TAG,
      dir: options["resource-objects-dir"],
      token,
      dryRun,
      label: "资源热补丁对象池",
    });
  }
  if (typeof options["mac-delta-objects-dir"] === "string") {
    await uploadContentAddressedObjects({
      owner,
      repo,
      tag: GITHUB_MAC_DELTA_OBJECTS_TAG,
      dir: options["mac-delta-objects-dir"],
      token,
      dryRun,
      label: "macOS 差分对象池",
    });
  }

  // 2. 上传本版产物与清单到 v<version> Release。
  const versionRelease = await ensureRelease({
    owner,
    repo,
    tag: versionTag,
    name: `无限画布 ${versionTag}`,
    body: notes || `Release ${versionTag}`,
    token,
  });
  versionRelease._token = token;
  const versionAssets = await listReleaseAssets({
    owner,
    repo,
    releaseId: versionRelease.id,
    token,
  });
  for (const item of artifactFiles) {
    console.log(`[publish-github] 上传 ${item.assetName} -> ${versionTag}`);
    await uploadAsset({
      owner,
      repo,
      release: versionRelease,
      existingAssets: versionAssets,
      assetName: item.assetName,
      localPath: item.localPath,
      contentType: item.contentType,
      overwrite: true,
    });
  }
  if (resourceManifestPath) {
    const assetName = githubResourceManifestAssetName(platform);
    console.log(`[publish-github] 上传 ${assetName} -> ${versionTag}`);
    await uploadAsset({
      owner,
      repo,
      release: versionRelease,
      existingAssets: versionAssets,
      assetName,
      content: readFileSync(resourceManifestPath),
      contentType: "application/json",
      overwrite: true,
    });
    await uploadAsset({
      owner,
      repo,
      release: versionRelease,
      existingAssets: versionAssets,
      assetName: `${assetName}.sig`,
      content: readFileSync(`${resourceManifestPath}.sig`),
      contentType: "text/plain; charset=utf-8",
      overwrite: true,
    });
  }
  if (macDeltaManifestPath) {
    const assetName = githubMacDeltaManifestAssetName(platform);
    console.log(`[publish-github] 上传 ${assetName} -> ${versionTag}`);
    await uploadAsset({
      owner,
      repo,
      release: versionRelease,
      existingAssets: versionAssets,
      assetName,
      content: readFileSync(macDeltaManifestPath),
      contentType: "application/json",
      overwrite: true,
    });
    await uploadAsset({
      owner,
      repo,
      release: versionRelease,
      existingAssets: versionAssets,
      assetName: `${assetName}.sig`,
      content: readFileSync(`${macDeltaManifestPath}.sig`),
      contentType: "text/plain; charset=utf-8",
      overwrite: true,
    });
  }

  // 3. 所有产物就绪后，最后更新滚动清单 Release(updates) 中的 <channel>-latest.json。
  const feedRelease = await ensureRelease({
    owner,
    repo,
    tag: GITHUB_UPDATES_FEED_TAG,
    name: "Auto-Update Feeds",
    body: "Rolling Tauri updater manifests (`*-latest.json`). Managed automatically.",
    token,
  });
  feedRelease._token = token;
  const feedAssets = await listReleaseAssets({
    owner,
    repo,
    releaseId: feedRelease.id,
    token,
  });
  const feedBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  const uploadedFeed = await uploadAsset({
    owner,
    repo,
    release: feedRelease,
    existingAssets: feedAssets,
    assetName: feedAssetName,
    content: feedBytes,
    contentType: "application/json",
    overwrite: true,
  });
  console.log(`[publish-github] 已发布更新清单：${uploadedFeed.url}`);
  return { manifest, versionTag, feedAssetName, feedUrl: uploadedFeed.url };
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  try {
    await publishGithubUpdates(parseArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`[publish-github] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
