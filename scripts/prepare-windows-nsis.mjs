import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const VERSION = "3.12.3";
const ARCHIVE_NAME = "nsisbi-" + VERSION + "-amd64.zip";
const ARCHIVE_PATH = "/project/nsisbi/nsisbi" + VERSION + "/" + ARCHIVE_NAME;
const ARCHIVE_SHA256 = "5a8d38e9f25670cd5c0f3f873bc7c4decad019f6eb7b4ecdd6ad944fbd6174ef";
const PLUGIN = "Plugins/x86-unicode/additional/nsis_tauri_utils.dll";
const PLUGIN_URL = "https://github.com/tauri-apps/nsis-tauri-utils/releases/download/nsis_tauri_utils-v0.5.3/nsis_tauri_utils.dll";
const PLUGIN_SHA256 = "5ba143b5db4a87d32d6e7802e033330aae56cbceabe0d1e3ba41948385ad4709";
const REQUIRED_HASHES = [
  ["makensis.exe", "694079e4f18bbba2316f464f35843690536b6fb72f551aa6f8e82fed70dd052b"],
  ["Bin/makensis.exe", "d98bb9410b84947c694025c3257daf86360d8c07e152023c6bc86792200d4940"],
  [PLUGIN, PLUGIN_SHA256],
];
// Tauri v2 uses the x86 Unicode installer plugin for x64 applications.
const DIRECTIVES = "Target x86-unicode\nOutFileMode aio\nSetCompressorNumThreads 0\n";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

async function readIfPresent(filename) {
  try {
    return await readFile(filename);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

async function downloadVerified(filename, urls, digest) {
  const existing = await readIfPresent(filename);
  if (existing && sha256(existing) === digest) return;
  for (const url of urls) {
    let contents;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) continue;
      contents = Buffer.from(await response.arrayBuffer());
    } catch {
      continue;
    }
    if (sha256(contents) !== digest) continue;
    await writeFile(filename, contents);
    return;
  }
  throw new Error("Unable to download and verify " + path.basename(filename));
}

async function usable(directory) {
  const conf = await readIfPresent(path.join(directory, "nsisconf.nsh"));
  if (!conf?.toString("utf8").startsWith(DIRECTIVES)) return false;
  for (const [name, digest] of REQUIRED_HASHES) {
    const bytes = await readIfPresent(path.join(directory, name));
    if (!bytes || sha256(bytes) !== digest) return false;
  }
  return true;
}

export async function assertWindowsNsisBi(directory) {
  if (!(await usable(directory))) {
    throw new Error("Tauri local toolset is missing verified NSISBI " + VERSION);
  }
}

export async function prepareWindowsNsisBi(root, environment) {
  const { target_directory } = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps"], {
    cwd: path.join(root, "src-tauri"),
    env: environment,
    encoding: "utf8",
    windowsHide: true,
  }));
  const directory = path.join(target_directory, ".tauri", "NSIS");
  if (!(await usable(directory))) {
    await mkdir(directory, { recursive: true });
    const archive = path.join(path.dirname(directory), ARCHIVE_NAME);
    const mirrors = ["downloads.sourceforge.net", "master.dl.sourceforge.net", "psychz.dl.sourceforge.net"];
    await downloadVerified(archive, mirrors.map(host => "https://" + host + ARCHIVE_PATH), ARCHIVE_SHA256);
    execFileSync("tar.exe", ["-xf", archive, "-C", directory], { windowsHide: true });
    const plugin = path.join(directory, PLUGIN);
    await mkdir(path.dirname(plugin), { recursive: true });
    await downloadVerified(plugin, [PLUGIN_URL], PLUGIN_SHA256);
    const config = path.join(directory, "nsisconf.nsh");
    const original = (await readFile(config, "utf8")).replace(/^\uFEFF/, "");
    await writeFile(config, DIRECTIVES + original);
  }
  await assertWindowsNsisBi(directory);
  console.log("[tauri-build] NSISBI " + VERSION + " with automatic compression threads");
  return directory;
}
