// 生成 Windows NSISBI HDiffPatch+Zstd 差分更新安装包，并用 updater 私钥签名及端到端自检重建。
//
// 用法示例：
//   bun scripts/build-windows-delta.mjs \
//     --baseline-version 3.0.0 \
//     --baseline-exe .cache/windows-delta/baselines/3.0.0/installed/infinite-canvas.exe \
//     --target-version 3.5.0 \
//     --target-exe src-tauri/target/release/infinite-canvas.exe \
//     --target-setup src-tauri/target/release/bundle/nsis/无限画布_3.5.0_x64-setup.exe
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  GITHUB_UPDATES_OWNER,
  GITHUB_UPDATES_REPO,
  GITHUB_UPDATES_WORKER_ORIGIN,
  githubAsciiAssetName,
  githubReleaseBaseUrl,
  githubReleaseTag,
} from "./github-updates-config.mjs";
import { assertWindowsNsisBi, prepareWindowsNsisBi } from "./prepare-windows-nsis.mjs";
import { DEFAULT_UPDATER_KEY_PATH, REPO_ROOT, resolveUpdaterSigningEnv } from "./tauri-build.mjs";
import { verifyUpdaterSignature } from "./verify-updater-signature.mjs";
import { parseArgs, readAppVersion } from "./write-latest-json.mjs";

const HDIFFPATCH_VERSION = "v5.1.3";
const HDIFFPATCH_ARCHIVE_NAME = `hdiffpatch_${HDIFFPATCH_VERSION}_bin_windows64.zip`;
const HDIFFPATCH_ARCHIVE_URL = `https://github.com/sisong/HDiffPatch/releases/download/${HDIFFPATCH_VERSION}/${HDIFFPATCH_ARCHIVE_NAME}`;
const HDIFFPATCH_ARCHIVE_SHA256 =
  "77f141386e5d8f785c1c846e10fbbc19b6c05aa00e3f59cc44670fb3f0e2ae94";
const HDIFFZ_SHA256 = "f5ed7ac622a2daf4a31cc21ffa8ea1717f92323e79ef5ae695c5c9238a282f52";
const HPATCHZ_SHA256 = "9703c694b5955c576d9f0e26e98b60941f0bbb53b382b1f1988d75d461e580cb";
const SEVENZIP_VERSION = "26.06";

const TEMPLATE_PATH = fileURLToPath(new URL("./windows-delta-upgrade.nsi", import.meta.url));
const HELPER_PATH = fileURLToPath(new URL("./windows-delta-upgrade.ps1", import.meta.url));
const RUN_HELPER = Buffer.from(
  "& ([scriptblock]::Create([IO.File]::ReadAllText([IO.Path]::Combine($env:IC_WINDOWS_UPGRADE_WORK, 'upgrade.ps1'), [Text.Encoding]::UTF8)))",
  "utf16le",
).toString("base64");

export async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function versionParts(version) {
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)) {
    throw new Error(`Windows 差分升级要求三段式语义版本号，收到：${version}`);
  }
  const parts = version.split(".").map(Number);
  if (parts.some((p) => p > 65535)) {
    throw new Error(`版本号超出 Windows 16 位字段范围：${version}`);
  }
  return [parts[0] * 65536 + parts[1], parts[2] * 65536];
}

async function listFilesMap(rootDir, prefix = "", out = new Map()) {
  if (!existsSync(rootDir)) return out;
  const entries = (await readdir(rootDir, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const full = path.join(rootDir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      await listFilesMap(full, rel, out);
    } else if (entry.isFile()) {
      const info = await stat(full);
      out.set(rel, {
        path: rel,
        fullPath: full,
        size: info.size,
        sha256: await sha256File(full),
      });
    }
  }
  return out;
}

export async function prepareHDiffPatch(root = REPO_ROOT) {
  const dir = path.join(root, ".cache", "tools", "hdiffpatch", HDIFFPATCH_VERSION);
  const binDir = path.join(dir, "windows64");
  const hdiffz = path.join(binDir, "hdiffz.exe");
  const hpatchz = path.join(binDir, "hpatchz.exe");
  if (
    existsSync(hdiffz) &&
    existsSync(hpatchz) &&
    (await sha256File(hdiffz)) === HDIFFZ_SHA256 &&
    (await sha256File(hpatchz)) === HPATCHZ_SHA256
  ) {
    return { dir, hdiffz, hpatchz };
  }
  await mkdir(dir, { recursive: true });
  const archive = path.join(dir, HDIFFPATCH_ARCHIVE_NAME);
  if (!existsSync(archive) || (await sha256File(archive)) !== HDIFFPATCH_ARCHIVE_SHA256) {
    console.log(`[windows-delta] 下载并校验 HDiffPatch ${HDIFFPATCH_VERSION}...`);
    const response = await fetch(HDIFFPATCH_ARCHIVE_URL, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) {
      throw new Error(`下载 HDiffPatch 失败：HTTP ${response.status}`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== HDIFFPATCH_ARCHIVE_SHA256) {
      throw new Error(`HDiffPatch 压缩包 SHA-256 校验失败：${digest}`);
    }
    await writeFile(archive, bytes);
  }
  execFileSync("tar.exe", ["-xf", archive, "-C", dir], { windowsHide: true });
  if (
    !existsSync(hdiffz) ||
    !existsSync(hpatchz) ||
    (await sha256File(hdiffz)) !== HDIFFZ_SHA256 ||
    (await sha256File(hpatchz)) !== HPATCHZ_SHA256
  ) {
    throw new Error("解压后的 hdiffz.exe / hpatchz.exe SHA-256 校验失败");
  }
  return { dir, hdiffz, hpatchz };
}

async function collectConfiguredResources(root = REPO_ROOT) {
  const conf = JSON.parse(await readFile(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  const resourceMap = conf.bundle?.resources ?? {};
  const out = new Map();
  for (const [srcRel, dstPrefix] of Object.entries(resourceMap)) {
    const srcAbs = path.join(root, "src-tauri", srcRel);
    const normalizedPrefix = String(dstPrefix).replaceAll("\\", "/").replace(/\/+$/, "");
    const info = await lstat(srcAbs);
    if (info.isDirectory()) {
      await listFilesMap(srcAbs, normalizedPrefix, out);
    } else if (info.isFile()) {
      out.set(normalizedPrefix, {
        path: normalizedPrefix,
        fullPath: srcAbs,
        size: info.size,
        sha256: await sha256File(srcAbs),
      });
    }
  }
  return out;
}

export async function prepareSevenZip(root = REPO_ROOT) {
  const dir = path.join(root, ".cache", "tools", "7zip", SEVENZIP_VERSION);
  const exe = path.join(dir, "7z.exe");
  if (existsSync(exe)) return exe;
  for (const candidate of [
    "C:\\Program Files\\7-Zip\\7z.exe",
    "C:\\Program Files (x86)\\7-Zip\\7z.exe",
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  await mkdir(dir, { recursive: true });
  execFileSync(
    "gh",
    [
      "release",
      "download",
      SEVENZIP_VERSION,
      "--repo",
      "ip7z/7zip",
      "--pattern",
      "7zr.exe",
      "--pattern",
      "7z2606-x64.exe",
      "--dir",
      dir,
      "--clobber",
    ],
    { stdio: "inherit", windowsHide: true },
  );
  const extracted = path.join(dir, "extracted");
  execFileSync(path.join(dir, "7zr.exe"), ["x", path.join(dir, "7z2606-x64.exe"), `-o${extracted}`, "-y"], {
    stdio: "ignore",
    windowsHide: true,
  });
  await copyFile(path.join(extracted, "7z.exe"), exe);
  await copyFile(path.join(extracted, "7z.dll"), path.join(dir, "7z.dll"));
  return exe;
}

function extractInstalledTree(sevenZipExe, setupExePath, outDir) {
  execFileSync(sevenZipExe, ["x", setupExePath, `-o${outDir}`, "-y"], {
    stdio: "ignore",
    windowsHide: true,
  });
}

async function collectExtractedInstalledFiles(extractedDir) {
  const all = await listFilesMap(extractedDir);
  const resources = new Map();
  let binary = null;
  for (const [rel, entry] of all.entries()) {
    const lower = rel.toLowerCase();
    if (lower.startsWith("$pluginsdir/") || lower === "uninstall.exe") continue;
    if (lower === "infinite-canvas.exe") {
      binary = entry;
      continue;
    }
    resources.set(rel, entry);
  }
  if (!binary) {
    throw new Error(`从安装包提取目录中未找到 infinite-canvas.exe：${extractedDir}`);
  }
  return { binary, resources };
}

export async function buildWindowsDeltaUpgrade({
  root = REPO_ROOT,
  baselineVersion,
  baselineSetup,
  baselineExe,
  baselineResourcesDir,
  targetVersion,
  targetExe,
  targetSetup,
  outputDir,
  owner = GITHUB_UPDATES_OWNER,
  repo = GITHUB_UPDATES_REPO,
  workerOrigin = GITHUB_UPDATES_WORKER_ORIGIN,
  compressionArgs = ["-m-6", "-SD", "-c-zstd-21-24"],
}) {
  if (process.platform !== "win32") {
    throw new Error("Windows 差分打包必须在 Windows 上运行");
  }
  const conf = JSON.parse(await readFile(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
  const product = conf.productName;
  const pubkey = conf.plugins.updater.pubkey;
  const resolvedTargetVersion = targetVersion ?? readAppVersion();
  const [targetHigh, targetLow] = versionParts(resolvedTargetVersion);
  const [baseHigh, baseLow] = versionParts(baselineVersion);
  if (baseHigh > targetHigh || (baseHigh === targetHigh && baseLow >= targetLow)) {
    throw new Error(`基线版本 ${baselineVersion} 必须严格低于目标版本 ${resolvedTargetVersion}`);
  }

  const { hdiffz, hpatchz } = await prepareHDiffPatch(root);
  const nsisDir = await prepareWindowsNsisBi(root, process.env);
  await assertWindowsNsisBi(nsisDir);

  const absTargetSetup = path.resolve(root, targetSetup);
  if (!existsSync(absTargetSetup)) {
    throw new Error(`缺少目标完整安装包：${absTargetSetup}`);
  }

  const outDir = path.resolve(
    root,
    outputDir ?? path.join(".cache", "windows-delta", resolvedTargetVersion),
  );
  await mkdir(outDir, { recursive: true });
  const stageDir = await mkdtemp(path.join(outDir, "stage-"));

  try {
    // 重要：Tauri 打包 NSIS 时会临时给 infinite-canvas.exe 注入 bundle-type 标记并在结束后还原。
    // 因此基线和目标均优先从真实 NSISBI setup.exe 中提取落盘二进制与资源，保证与用户机 100% 字节一致。
    const sevenZip = await prepareSevenZip(root);
    let absBaseExe;
    let baselineResources;
    if (baselineSetup) {
      const absBaseSetup = path.resolve(root, baselineSetup);
      if (!existsSync(absBaseSetup)) {
        throw new Error(`缺少基线安装包：${absBaseSetup}`);
      }
      const baseExtractDir = path.join(stageDir, "baseline-installed");
      console.log(`[windows-delta] 从基线安装包提取真实落盘文件：${path.basename(absBaseSetup)}...`);
      extractInstalledTree(sevenZip, absBaseSetup, baseExtractDir);
      const baseTree = await collectExtractedInstalledFiles(baseExtractDir);
      absBaseExe = baseTree.binary.fullPath;
      baselineResources = baseTree.resources;
    } else {
      absBaseExe = path.resolve(root, baselineExe);
      if (!existsSync(absBaseExe)) {
        throw new Error(`缺少基线主程序：${absBaseExe}`);
      }
      baselineResources = baselineResourcesDir
        ? await listFilesMap(path.resolve(root, baselineResourcesDir))
        : await collectConfiguredResources(root);
    }

    const targetExtractDir = path.join(stageDir, "target-installed");
    console.log(`[windows-delta] 从目标安装包提取真实落盘文件：${path.basename(absTargetSetup)}...`);
    extractInstalledTree(sevenZip, absTargetSetup, targetExtractDir);
    const targetTree = await collectExtractedInstalledFiles(targetExtractDir);
    const absTargetExe = targetExe ? path.resolve(root, targetExe) : targetTree.binary.fullPath;
    const targetResources = targetTree.resources;

    const [baseExeStat, targetExeStat, targetSetupStat] = await Promise.all([
      stat(absBaseExe),
      stat(absTargetExe),
      stat(absTargetSetup),
    ]);
    const [baseExeSha256, targetExeSha256, targetSetupSha256] = await Promise.all([
      sha256File(absBaseExe),
      sha256File(absTargetExe),
      sha256File(absTargetSetup),
    ]);
    if (baseExeSha256 === targetExeSha256) {
      throw new Error("基线与目标 infinite-canvas.exe 哈希完全一致，无需差分");
    }

    const reusedResources = [];
    const addedOrChangedFiles = [];
    const removedFiles = [];

    for (const [rel, targetFile] of targetResources.entries()) {
      const baseFile = baselineResources.get(rel);
      if (baseFile && baseFile.size === targetFile.size && baseFile.sha256 === targetFile.sha256) {
        reusedResources.push({ path: rel, size: targetFile.size, sha256: targetFile.sha256 });
      } else {
        addedOrChangedFiles.push(targetFile);
      }
    }
    for (const rel of baselineResources.keys()) {
      if (!targetResources.has(rel)) {
        removedFiles.push(rel);
      }
    }
    // 1. 生成 HDiffPatch + Zstd 二进制差分补丁（全局后缀数组匹配 + 极限 Zstd 压缩）
    const patchPath = path.join(stageDir, "infinite-canvas.exe.hdiff");
    console.log(
      `[windows-delta] 运行 hdiffz (${compressionArgs.join(" ")})：${baselineVersion} -> ${resolvedTargetVersion}...`,
    );
    const diffStart = Date.now();
    execFileSync(hdiffz, [...compressionArgs, absBaseExe, absTargetExe, patchPath], {
      stdio: "inherit",
      windowsHide: true,
    });
    const diffSec = ((Date.now() - diffStart) / 1000).toFixed(1);
    const patchStat = await stat(patchPath);
    const patchSha256 = await sha256File(patchPath);
    console.log(
      `[windows-delta] 补丁生成完成（${diffSec}s）：${(patchStat.size / 1024 / 1024).toFixed(2)} MiB` +
        `（相对目标主程序压缩率 ${(100 * (1 - patchStat.size / targetExeStat.size)).toFixed(2)}%）`,
    );

    // 2. 强制端到端自检：用 hpatchz 对真实基线 exe 重建目标 exe，验证 SHA-256 100% 字节一致
    const reconstructedExe = path.join(stageDir, "reconstructed-infinite-canvas.exe");
    console.log("[windows-delta] 端到端自检：使用 hpatchz 重建目标主程序并核验 SHA-256...");
    const patchStart = Date.now();
    execFileSync(hpatchz, ["-f", "-s-64m", absBaseExe, patchPath, reconstructedExe], {
      stdio: "inherit",
      windowsHide: true,
    });
    const patchSec = ((Date.now() - patchStart) / 1000).toFixed(1);
    const reconstructedSha256 = await sha256File(reconstructedExe);
    if (reconstructedSha256 !== targetExeSha256) {
      throw new Error(
        `HDiffPatch 自检失败：重建 SHA-256(${reconstructedSha256}) != 目标 SHA-256(${targetExeSha256})`,
      );
    }
    await rm(reconstructedExe, { force: true });
    console.log(`[windows-delta] 重建自检通过（${patchSec}s，SHA-256 字节级一致）`);

    // 3. 准备新增/变更资源目录（如有）
    const payloadDir = path.join(stageDir, "payload");
    if (addedOrChangedFiles.length > 0) {
      for (const file of addedOrChangedFiles) {
        const dest = path.join(payloadDir, file.path.replaceAll("/", path.sep));
        await mkdir(path.dirname(dest), { recursive: true });
        await copyFile(file.fullPath, dest);
      }
    }

    // 4. 构建完整清单（基线校验 + 补丁摘要 + 全量目标校验 + 代理优先/直连兜底完整包 URL）
    const releaseTag = githubReleaseTag(resolvedTargetVersion);
    const setupAsciiName = githubAsciiAssetName(path.basename(absTargetSetup));
    const directFallbackUrl = `${githubReleaseBaseUrl(releaseTag, { owner, repo })}/${encodeURIComponent(setupAsciiName)}`;
    const fallbackUrls = [];
    if (workerOrigin) {
      fallbackUrls.push(
        `${workerOrigin.replace(/\/+$/, "")}/releases/download/${encodeURIComponent(releaseTag)}/${encodeURIComponent(setupAsciiName)}`,
      );
    }
    fallbackUrls.push(directFallbackUrl);

    const totalInstalledBytes =
      targetExeStat.size +
      [...targetResources.values()].reduce((sum, item) => sum + item.size, 0);
    const estimatedKb = Math.ceil(totalInstalledBytes / 1024);

    const manifest = {
      schemaVersion: 1,
      algorithm: "hdiffpatch-zstd",
      hdiffpatchVersion: HDIFFPATCH_VERSION,
      baselineVersion,
      targetVersion: resolvedTargetVersion,
      binary: {
        path: "infinite-canvas.exe",
        baseSize: baseExeStat.size,
        baseSha256: baseExeSha256,
        targetSize: targetExeStat.size,
        targetSha256: targetExeSha256,
      },
      patch: {
        size: patchStat.size,
        sha256: patchSha256,
      },
      baseline: [
        { path: "infinite-canvas.exe", size: baseExeStat.size, sha256: baseExeSha256 },
        ...reusedResources,
      ],
      files: addedOrChangedFiles.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256 })),
      removed: removedFiles,
      target: [
        { path: "infinite-canvas.exe", size: targetExeStat.size, sha256: targetExeSha256 },
        ...[...targetResources.values()].map((f) => ({
          path: f.path,
          size: f.size,
          sha256: f.sha256,
        })),
      ],
      full: {
        urls: fallbackUrls,
        url: fallbackUrls[0],
        size: targetSetupStat.size,
        sha256: targetSetupSha256,
      },
    };
    const manifestPath = path.join(stageDir, "upgrade.json");
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");

    // 5. 使用 NSISBI 编译自包含差分升级安装包
    const upgradeFileName = `infinite-canvas_${resolvedTargetVersion}_x64-upgrade.exe`;
    const upgradePath = path.join(outDir, upgradeFileName);
    const makensisArgs = [
      "/INPUTCHARSET",
      "UTF8",
      "/V2",
      `/DPRODUCT=${product}`,
      `/DVERSION=${resolvedTargetVersion}`,
      `/DBASELINE_VERSION=${baselineVersion}`,
      `/DVERSION_HIGH=${targetHigh}`,
      `/DVERSION_LOW=${targetLow}`,
      `/DESTIMATED_KB=${estimatedKb}`,
      `/DOUTPUT=${upgradePath}`,
      `/DHPATCHZ=${hpatchz}`,
      `/DPATCH=${patchPath}`,
      `/DINVENTORY=${manifestPath}`,
      `/DHELPER=${HELPER_PATH}`,
      `/DRUN_HELPER=${RUN_HELPER}`,
      ...(addedOrChangedFiles.length > 0 ? [`/DPAYLOAD_DIR=${payloadDir}`] : []),
      TEMPLATE_PATH,
    ];
    console.log(`[windows-delta] 编译 NSISBI 差分升级包 -> ${upgradeFileName}...`);
    execFileSync(path.join(nsisDir, "makensis.exe"), makensisArgs, {
      cwd: stageDir,
      stdio: "inherit",
      windowsHide: true,
      timeout: 180_000,
    });

    // 6. 用 updater 私钥签名并校验 minisign 签名
    const signingEnv = resolveUpdaterSigningEnv(process.env, DEFAULT_UPDATER_KEY_PATH);
    delete signingEnv.TAURI_SIGNING_PRIVATE_KEY_PATH;
    execFileSync(
      process.execPath,
      [
        path.join(root, "node_modules/@tauri-apps/cli/tauri.js"),
        "signer",
        "sign",
        "--app-version",
        resolvedTargetVersion,
        upgradePath,
      ],
      { cwd: root, env: signingEnv, stdio: "inherit", windowsHide: true, timeout: 60_000 },
    );
    const upgradeSigPath = `${upgradePath}.sig`;
    await verifyUpdaterSignature(upgradePath, upgradeSigPath, pubkey);

    const upgradeStat = await stat(upgradePath);
    const upgradeSha256 = await sha256File(upgradePath);
    if (upgradeStat.size >= targetSetupStat.size) {
      throw new Error(
        `差分升级包（${upgradeStat.size}）未小于完整包（${targetSetupStat.size}），放弃差分发布`,
      );
    }

    const receipt = {
      schemaVersion: 1,
      algorithm: "hdiffpatch-zstd",
      hdiffpatchVersion: HDIFFPATCH_VERSION,
      compressionArgs,
      baselineVersion,
      targetVersion: resolvedTargetVersion,
      fullSetup: {
        path: absTargetSetup,
        size: targetSetupStat.size,
        sha256: targetSetupSha256,
      },
      upgradeExe: {
        fileName: upgradeFileName,
        path: upgradePath,
        sigPath: upgradeSigPath,
        size: upgradeStat.size,
        sha256: upgradeSha256,
        savingsBytes: targetSetupStat.size - upgradeStat.size,
        savingsPercent: Number((100 * (1 - upgradeStat.size / targetSetupStat.size)).toFixed(2)),
      },
      patch: {
        size: patchStat.size,
        sha256: patchSha256,
      },
      reusedResourcesCount: reusedResources.length,
      changedResourcesCount: addedOrChangedFiles.length,
      removedResourcesCount: removedFiles.length,
      manifest,
    };
    const receiptPath = path.join(outDir, "delta-receipt.json");
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + "\n", "utf8");
    console.log(
      `[windows-delta] 完成并验签：${upgradeFileName} (${(upgradeStat.size / 1024 / 1024).toFixed(2)} MiB` +
        `，比全量包 ${(targetSetupStat.size / 1024 / 1024).toFixed(2)} MiB 节省 ${receipt.upgradeExe.savingsPercent}%)`,
    );
    return receipt;
  } finally {
    await rm(stageDir, { recursive: true, force: true });
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  try {
    const args = parseArgs(process.argv.slice(2));
    await buildWindowsDeltaUpgrade({
      baselineVersion: String(args["baseline-version"] ?? ""),
      baselineSetup:
        typeof args["baseline-setup"] === "string" ? args["baseline-setup"] : undefined,
      baselineExe: typeof args["baseline-exe"] === "string" ? args["baseline-exe"] : undefined,
      baselineResourcesDir:
        typeof args["baseline-resources-dir"] === "string"
          ? args["baseline-resources-dir"]
          : undefined,
      targetVersion: typeof args["target-version"] === "string" ? args["target-version"] : undefined,
      targetExe: typeof args["target-exe"] === "string" ? args["target-exe"] : undefined,
      targetSetup: String(args["target-setup"] ?? ""),
      outputDir: typeof args["output-dir"] === "string" ? args["output-dir"] : undefined,
    });
  } catch (error) {
    console.error(`[windows-delta] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
