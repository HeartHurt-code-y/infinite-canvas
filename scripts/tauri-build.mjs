// 包装 `tauri build`：有升级签名私钥时才生成 updater 产物。
//
// createUpdaterArtifacts 一旦打开，没有 TAURI_SIGNING_PRIVATE_KEY（或私钥文件）
// 构建会直接失败。本仓库的 CI 在配齐密钥之前仍要能打出普通安装包，所以默认
// tauri.conf.json 不打开该开关，由这里按密钥是否存在再合并 tauri.updater.conf.json。
import { spawn } from "node:child_process";
import { existsSync, lstatSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { assertWindowsNsisBi, prepareWindowsNsisBi } from "./prepare-windows-nsis.mjs";
import { verifyGeneratedNsisEditionResources } from "./verify-nsis-edition-resources.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
export const DEFAULT_UPDATER_KEY_PATH = path.join(REPO_ROOT, "src-tauri", ".updater-key");
export const UPDATER_CONFIG_PATH = path.join(REPO_ROOT, "src-tauri", "tauri.updater.conf.json");
const NSISBI_CONFIG_PATH = path.join(REPO_ROOT, "src-tauri", "tauri.nsisbi.conf.json");
const GIB = 1024 ** 3;
const BUILD_MEMORY_HEADROOM = 2 * GIB;
const MEMORY_PER_BUILD_JOB = 1.25 * GIB;

/**
 * @param {{
 *   privateKey?: string | undefined,
 *   privateKeyPath?: string | undefined,
 *   keyFileExists?: boolean | undefined,
 * }} env
 */
export function shouldEnableUpdaterArtifacts(env) {
  if (typeof env.privateKey === "string" && env.privateKey.trim() !== "") return true;
  if (typeof env.privateKeyPath === "string" && env.privateKeyPath.trim() !== "") return true;
  return env.keyFileExists === true;
}

/**
 * @param {{
 *   enableUpdaterArtifacts: boolean,
 *   passthrough?: readonly string[] | undefined,
 *   singleEditionConfig?: boolean,
 *   useNsisBi?: boolean,
 * }} options
 */
export function buildTauriCliArgs(options) {
  const args = ["build"];
  if (options.enableUpdaterArtifacts && !options.singleEditionConfig) {
    args.push("--config", UPDATER_CONFIG_PATH);
  }
  if (options.useNsisBi && !options.singleEditionConfig) {
    args.push("--config", NSISBI_CONFIG_PATH);
  }
  if (options.passthrough && options.passthrough.length > 0) {
    args.push(...options.passthrough);
  }
  return args;
}

// Tauri merges CLI overlays together before applying them to the base config.
// Keep edition resource tombstones and the signing flag in one overlay.
export function configureEditionUpdaterConfig(
  passthrough,
  { edition, enableUpdaterArtifacts, useNsisBi = false, root = REPO_ROOT },
) {
  if (!edition) return false;
  if (edition !== "online" && edition !== "offline")
    throw new Error("Invalid distribution edition");
  const expected = path.join(
    root,
    ".cache/tauri-editions",
    edition,
    "tauri-edition.generated.json",
  );
  const configFlags = passthrough.filter(
    (argument) => argument === "--config" || argument === "-c" || argument.startsWith("--config="),
  );
  const position = passthrough.indexOf("--config");
  if (
    configFlags.length !== 1 ||
    position < 0 ||
    path.resolve(passthrough[position + 1] ?? "") !== expected
  )
    throw new Error("Edition build requires its single generated resource/signing config");
  const info = lstatSync(expected);
  if (!info.isFile() || info.isSymbolicLink())
    throw new Error("Generated edition config must be a regular file");
  const config = JSON.parse(readFileSync(expected, "utf8"));
  config.bundle = { ...config.bundle, createUpdaterArtifacts: enableUpdaterArtifacts };
  if (useNsisBi) config.bundle.useLocalToolsDir = true;
  writeFileSync(expected, JSON.stringify(config, null, 2) + "\n");
  return true;
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @param {string} defaultKeyPath
 */
export function resolveUpdaterSigningEnv(env, defaultKeyPath) {
  const next = { ...env };
  const hasInlineKey =
    typeof next.TAURI_SIGNING_PRIVATE_KEY === "string" &&
    next.TAURI_SIGNING_PRIVATE_KEY.trim() !== "";
  if (hasInlineKey) {
    // CI secrets can retain a UTF-8 BOM or trailing newline from the key file.
    // Normalize the key exactly like file input; passwords stay byte-for-byte.
    next.TAURI_SIGNING_PRIVATE_KEY = next.TAURI_SIGNING_PRIVATE_KEY.trim();
  }
  const hasPath =
    typeof next.TAURI_SIGNING_PRIVATE_KEY_PATH === "string" &&
    next.TAURI_SIGNING_PRIVATE_KEY_PATH.trim() !== "";
  if (!hasInlineKey && !hasPath && existsSync(defaultKeyPath)) {
    next.TAURI_SIGNING_PRIVATE_KEY_PATH = defaultKeyPath;
  }
  const keyPath =
    typeof next.TAURI_SIGNING_PRIVATE_KEY_PATH === "string"
      ? next.TAURI_SIGNING_PRIVATE_KEY_PATH
      : "";
  // `tauri build` 的 updater 产物只认 TAURI_SIGNING_PRIVATE_KEY 正文；
  // PATH 变量只对 `tauri signer sign` 生效。本地有密钥文件时把正文灌进去。
  if (!hasInlineKey && keyPath !== "" && existsSync(keyPath)) {
    next.TAURI_SIGNING_PRIVATE_KEY = readFileSync(keyPath, "utf8").trim();
  }
  if (keyPath === defaultKeyPath && next.TAURI_SIGNING_PRIVATE_KEY_PASSWORD === undefined) {
    // This repository's local encrypted key uses an empty password. Pass the
    // empty value only to the child process so unattended builds never prompt.
    next.TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "";
  }
  return next;
}

export function resolveReleaseCargoEnv(environment, passthrough) {
  const desktop = process.platform === "win32" || process.platform === "darwin";
  if (!desktop || passthrough.includes("--debug") || passthrough.includes("-d")) return environment;

  const cpus = availableParallelism();
  const availableBytes = Math.min(process.availableMemory(), totalmem());
  const memoryJobs = Math.floor((availableBytes - BUILD_MEMORY_HEADROOM) / MEMORY_PER_BUILD_JOB);
  const jobs = Math.max(1, Math.min(cpus, memoryJobs));
  // Cargo's jobserver limits concurrent work. Keep the codegen layout stable
  // on this machine so changes in available memory can reuse release artifacts.
  const env = {
    ...environment,
    CARGO_BUILD_JOBS: environment.CARGO_BUILD_JOBS?.trim() || String(jobs),
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS:
      environment.CARGO_PROFILE_RELEASE_CODEGEN_UNITS?.trim() || String(cpus),
    CARGO_PROFILE_RELEASE_LTO: environment.CARGO_PROFILE_RELEASE_LTO?.trim() || "thin",
  };
  console.log(
    `[tauri-build] Cargo release jobs=${env.CARGO_BUILD_JOBS}, ` +
      `codegen-units=${env.CARGO_PROFILE_RELEASE_CODEGEN_UNITS}, lto=${env.CARGO_PROFILE_RELEASE_LTO} ` +
      `(${cpus} CPUs, ${(availableBytes / GIB).toFixed(1)} GiB available)`,
  );
  return env;
}

function runTauri(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn("bun", ["run", "tauri", ...args], {
      cwd: REPO_ROOT,
      env,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

async function main() {
  const passthrough = process.argv.slice(2);
  if (passthrough[0] === "--partner") {
    const partnerArgs = passthrough.slice(1);
    process.exitCode = await runTauri(
      ["build", "--config", "src-tauri/tauri.partner.conf.json", "--features", "partner-license", ...partnerArgs],
      resolveReleaseCargoEnv(process.env, partnerArgs),
    );
    return;
  }

  const keyFileExists = existsSync(DEFAULT_UPDATER_KEY_PATH);
  const env = resolveUpdaterSigningEnv(process.env, DEFAULT_UPDATER_KEY_PATH);
  const enableUpdaterArtifacts = shouldEnableUpdaterArtifacts({
    privateKey: env.TAURI_SIGNING_PRIVATE_KEY,
    privateKeyPath: env.TAURI_SIGNING_PRIVATE_KEY_PATH,
    keyFileExists,
  });
  if (!enableUpdaterArtifacts) {
    console.warn(
      "[tauri-build] 未找到升级签名私钥，本次只打安装包，不生成 in-app 更新产物。请把 src-tauri/.updater-key 放到构建机，或设置 TAURI_SIGNING_PRIVATE_KEY。",
    );
  }
  const bundlesIndex = passthrough.findIndex((argument) => argument === "--bundles" || argument === "-b");
  const bundles = bundlesIndex >= 0
    ? (passthrough[bundlesIndex + 1] ?? "")
    : passthrough.find((argument) => argument.startsWith("--bundles="))?.slice(10);
  const buildMacPackage =
    process.platform === "darwin" &&
    !env.IC_DISTRIBUTION_EDITION &&
    bundles === undefined &&
    !passthrough.includes("--no-bundle");
  if (buildMacPackage) passthrough.push("--bundles", "app");
  const buildNsis =
    process.platform === "win32" &&
    !passthrough.includes("--no-bundle") &&
    (bundles === undefined || bundles === "all" || bundles.split(",").includes("nsis"));
  const singleEditionConfig = configureEditionUpdaterConfig(passthrough, {
    edition: env.IC_DISTRIBUTION_EDITION,
    enableUpdaterArtifacts,
    useNsisBi: buildNsis,
  });
  const nsisTools = buildNsis ? await prepareWindowsNsisBi(REPO_ROOT, env) : undefined;
  const code = await runTauri(
    buildTauriCliArgs({ enableUpdaterArtifacts, passthrough, singleEditionConfig, useNsisBi: buildNsis }),
    resolveReleaseCargoEnv(env, passthrough),
  );
  if (code !== 0) {
    process.exitCode = code;
    return;
  }
  if (nsisTools) await assertWindowsNsisBi(nsisTools);
  const targetAt = passthrough.findIndex((argument) => argument === "--target" || argument === "-t");
  const target =
    targetAt < 0
      ? passthrough.find((argument) => argument.startsWith("--target="))?.slice(9)
      : passthrough[targetAt + 1];
  const profile = passthrough.includes("--debug") || passthrough.includes("-d") ? "debug" : "release";
  const targetDirectory = env.CARGO_TARGET_DIR ?? path.join(REPO_ROOT, "src-tauri/target");
  if (env.IC_DISTRIBUTION_EDITION && buildNsis) {
    const count = await verifyGeneratedNsisEditionResources({
      root: REPO_ROOT,
      edition: env.IC_DISTRIBUTION_EDITION,
      targetDirectory,
      target,
      profile,
    });
    console.log(
      `[tauri-build] ${env.IC_DISTRIBUTION_EDITION} NSIS exact resource table verified: ${count} files`,
    );
  }
  if (buildMacPackage) {
    const selectedTarget = target ?? env.CARGO_BUILD_TARGET;
    const bundleRoot = path.join(targetDirectory, ...(selectedTarget ? [selectedTarget] : []), profile, "bundle");
    const { productName, version, identifier } = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "src-tauri/tauri.conf.json"), "utf8"),
    );
    const architecture = selectedTarget?.split("-")[0] ?? process.arch;
    const artifactArch = { arm64: "aarch64", x86_64: "x64" }[architecture] ?? architecture;
    const filename = path.join(bundleRoot, "pkg", `${productName}_${version}_${artifactArch}.pkg`);
    const { createMacInstallPackage } = await import("./create-macos-install-package.mjs");
    await createMacInstallPackage({
      filename,
      appPath: path.join(bundleRoot, "macos", `${productName}.app`),
      applicationVersion: version,
      identifier,
      root: REPO_ROOT,
    });
    console.log(`[tauri-build] macOS installation PKG: ${filename}`);
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  try {
    await main();
  } catch (error) {
    console.error(`[tauri-build] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
