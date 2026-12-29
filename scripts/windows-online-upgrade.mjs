import { execFileSync } from "node:child_process";
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertWindowsNsisBi } from "./prepare-windows-nsis.mjs";
import {
  assertComponentRoot,
  componentBytesSha256,
  componentFileSha256,
  componentPathIsValid,
} from "./runtime-resources.mjs";
import { onlineObjectUrl } from "./online-update-transport.mjs";
import { DEFAULT_UPDATER_KEY_PATH, resolveUpdaterSigningEnv } from "./tauri-build.mjs";
import { tosUpdatesObjectKey } from "./tos-updates-config.mjs";
import { verifyUpdaterSignature } from "./verify-updater-signature.mjs";

const SHA256 = /^[a-f0-9]{64}$/;
const BINARY = "infinite-canvas.exe";
const UNINSTALLER = "uninstall.exe";
const TEMPLATE = fileURLToPath(new URL("./windows-online-upgrade.nsi", import.meta.url));
const HELPER = fileURLToPath(new URL("./windows-online-upgrade.ps1", import.meta.url));
const RUN_HELPER = Buffer.from(
  "& ([scriptblock]::Create([IO.File]::ReadAllText([IO.Path]::Combine($env:IC_WINDOWS_UPGRADE_WORK, 'upgrade.ps1'), [Text.Encoding]::UTF8)))",
  "utf16le",
).toString("base64");

export const windowsUpgradeName = (version) => `无限画布_${version}_x64-online-upgrade.exe`;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

async function regularFile(filename, root, limit) {
  await assertComponentRoot(path.dirname(filename), root);
  const info = await lstat(filename);
  requireValue(info.isFile() && !info.isSymbolicLink() && info.size > 0 && info.size <= limit,
    `Invalid Windows update input: ${filename}`);
  return info;
}

async function readJson(filename, root) {
  await regularFile(filename, root, 4 * 1024 * 1024);
  return JSON.parse((await readFile(filename, "utf8")).replace(/^\uFEFF/, ""));
}

function versionParts(version) {
  requireValue(typeof version === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version),
    "Windows differential requires a three-part installed version");
  const parts = version.split(".").map(Number);
  requireValue(parts.every(part => part <= 65535), "Windows version fields exceed 16 bits");
  return [parts[0] * 65536 + parts[1], parts[2] * 65536];
}

function installPath(value) {
  const relative = typeof value === "string" ? value.replaceAll("\\", "/") : "";
  requireValue(componentPathIsValid(relative), "Invalid relative path in Windows differential inventory");
  return relative;
}

function fileInventory(inventory, receipt, resourceCount) {
  requireValue(Array.isArray(inventory.targetFiles) &&
    inventory.targetFiles.length === resourceCount + 2 && Array.isArray(inventory.changed),
    "Windows differential inventory does not cover the complete NSIS installation");
  const target = new Map();
  for (const row of inventory.targetFiles) {
    const relative = installPath(row.path);
    const key = relative.toLowerCase();
    requireValue(!target.has(key) && Number.isSafeInteger(row.size) && row.size >= 0 && SHA256.test(row.sha256),
      `Invalid or duplicate target file: ${relative}`);
    target.set(key, { path: relative, size: row.size, sha256: row.sha256 });
  }
  const changed = new Set();
  for (const row of inventory.changed) {
    const relative = installPath(row.path);
    const key = relative.toLowerCase();
    const expected = target.get(key);
    requireValue(!changed.has(key) &&
      (row.mode === "remove" ? !expected :
        ["file", "hdiffpatch"].includes(row.mode) && expected?.sha256 === row.targetSha256 && expected),
      `Inconsistent differential target: ${relative}`);
    if (key === BINARY) {
      requireValue(row.mode === "hdiffpatch" && row.baseSha256 === receipt.baseExeSha256,
        "Windows differential must use the declared HDiffPatch baseline executable");
    }
    changed.add(key);
  }
  requireValue(changed.has(BINARY) && target.get(BINARY)?.sha256 === receipt.executableSha256 &&
    target.has(UNINSTALLER), "Windows differential is missing its executable or uninstaller");
  const reused = [...target].filter(([key]) => !changed.has(key)).map(([, file]) => file);
  requireValue(reused.length === receipt.reusedFiles && changed.size === receipt.changed,
    "Windows differential file counts do not match the build receipt");
  return {
    baseline: [
      { path: BINARY, sha256: receipt.baseExeSha256 },
      ...reused,
      ...(changed.has(UNINSTALLER) ? [{ path: UNINSTALLER }] : []),
    ],
    target: [...target.values()],
  };
}

async function compileUpgrade({ root, directory, name, version, product, delta, deltaSha256, manifest, pubkey }) {
  const [high, low] = versionParts(version);
  const nsis = path.join(root, ".cache/tauri-editions/online/target/.tauri/NSIS");
  await assertWindowsNsisBi(nsis);
  const staging = await mkdtemp(path.join(path.dirname(directory), "stage-"));
  const output = path.join(staging, name);
  const inventory = path.join(staging, "upgrade.json");
  const embeddedDelta = path.join(staging, "delta.exe");
  await copyFile(delta, embeddedDelta);
  requireValue(await componentFileSha256(embeddedDelta) === deltaSha256,
    "Windows differential changed while preparing the upgrade");
  await writeFile(inventory, manifest);
  execFileSync(path.join(nsis, "makensis.exe"), [
    "/INPUTCHARSET", "UTF8", "/V2",
    `/DPRODUCT=${product}`, `/DVERSION=${version}`,
    `/DVERSION_HIGH=${high}`, `/DVERSION_LOW=${low}`,
    `/DOUTPUT=${output}`, `/DDELTA=${embeddedDelta}`, `/DINVENTORY=${inventory}`,
    `/DHELPER=${HELPER}`, `/DRUN_HELPER=${RUN_HELPER}`, TEMPLATE,
  ], { cwd: staging, stdio: "inherit", windowsHide: true, timeout: 120_000 });
  const env = resolveUpdaterSigningEnv(process.env, DEFAULT_UPDATER_KEY_PATH);
  delete env.TAURI_SIGNING_PRIVATE_KEY_PATH;
  try {
    execFileSync(process.execPath, [
      path.join(root, "node_modules/@tauri-apps/cli/tauri.js"), "signer", "sign", output,
    ], { cwd: root, env, stdio: "ignore", windowsHide: true, timeout: 60_000 });
  } catch {
    throw new Error("Windows online upgrade signing failed");
  }
  await verifyUpdaterSignature(output, output + ".sig", pubkey);
  await unlink(embeddedDelta);
  try {
    await rename(staging, directory);
  } catch (error) {
    // A simultaneous preparation may already have installed this exact cache entry.
    if (!["EEXIST", "ENOTEMPTY", "EPERM"].includes(error.code) ||
        !(await lstat(directory).catch(() => null))?.isDirectory()) throw error;
  }
}

export async function prepareWindowsOnlineUpgrade(plan, deltaDirectory, deltaName) {
  requireValue(process.platform === "win32" && plan.platform === "windows-x86_64",
    "Windows differential publication needs the Windows NSIS toolchain");
  const { root, applicationVersion: version, channel } = plan;
  const input = path.resolve(root, deltaDirectory);
  const receipt = await readJson(path.join(input, "prepared.json"), root);
  const inventory = await readJson(path.join(input, "delta-inventory.json"), root);
  const delta = path.join(input, deltaName);
  const full = plan.objects.find(entry => entry.path === plan.verification.installer.path);
  const [high, low] = versionParts(version);
  const [baseHigh, baseLow] = versionParts(receipt.baseline);
  requireValue(full && receipt.version === version && receipt.filename === deltaName &&
    (baseHigh < high || (baseHigh === high && baseLow < low)) &&
    receipt.fullSha256 === full.sha256 && receipt.fullBytes === full.size &&
    SHA256.test(receipt.baseExeSha256) && SHA256.test(receipt.deltaSha256) &&
    SHA256.test(receipt.signatureSha256) && SHA256.test(receipt.executableSha256),
    "Windows differential receipt does not match the signed full release and an older baseline");
  const deltaInfo = await regularFile(delta, root, full.size);
  const deltaSignaturePath = delta + ".sig";
  await regularFile(deltaSignaturePath, root, 4096);
  const deltaSignatureBytes = await readFile(deltaSignaturePath);
  requireValue(deltaInfo.size === receipt.deltaBytes &&
    await componentFileSha256(delta) === receipt.deltaSha256 &&
    componentBytesSha256(deltaSignatureBytes) === receipt.signatureSha256,
    "Windows differential changed after verification");

  const config = await readJson(path.join(root, "src-tauri/tauri.conf.json"), root);
  const pubkey = config.plugins.updater.pubkey;
  requireValue(config.version === version && config.bundle.publisher === "infinitecanvas" &&
    config.bundle.windows.nsis.installMode === "currentUser" &&
    deltaName.startsWith(config.productName + "_"), "Unexpected Windows installation scope");
  await verifyUpdaterSignature(delta, deltaSignaturePath, pubkey);
  const manifest = JSON.stringify({
    ...fileInventory(inventory, receipt, plan.verification.nsisResourceCount),
    full: { url: full.url, size: full.size, sha256: full.sha256 },
  }) + "\n";
  const identity = componentBytesSha256(Buffer.from(JSON.stringify({
    template: componentBytesSha256(await readFile(TEMPLATE)),
    helper: componentBytesSha256(await readFile(HELPER)),
    runHelper: RUN_HELPER, version, pubkey, manifest, delta: receipt.deltaSha256,
  })));
  const parent = path.join(root, ".cache/online-publish/windows-upgrade", version);
  await mkdir(parent, { recursive: true });
  await assertComponentRoot(parent, root);
  const directory = path.join(parent, identity);
  const filename = windowsUpgradeName(version);
  if (!(await lstat(directory).catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  }))) {
    await compileUpgrade({
      root, directory, name: filename, version, product: config.productName,
      delta, deltaSha256: receipt.deltaSha256, manifest, pubkey,
    });
  }
  const program = path.join(directory, filename);
  const signaturePath = program + ".sig";
  await regularFile(program, root, full.size - 1);
  await regularFile(signaturePath, root, 4096);
  await verifyUpdaterSignature(program, signaturePath, pubkey);
  const signature = (await readFile(signaturePath, "utf8")).trim();
  const objects = await Promise.all([program, signaturePath].map(async (localPath) => {
    const objectKey = tosUpdatesObjectKey(`${channel}/${path.basename(localPath)}`);
    return {
      localPath, objectKey, url: onlineObjectUrl(objectKey), size: (await lstat(localPath)).size,
      sha256: await componentFileSha256(localPath),
      contentType: localPath === program ? "application/octet-stream" : "text/plain",
    };
  }));
  const feed = JSON.parse(plan.feedBody);
  feed.platforms[plan.platform] = { url: objects[0].url, signature };
  const feedBody = Buffer.from(JSON.stringify(feed, null, 2) + "\n");
  const feedPath = path.join(directory, "latest.json");
  await writeFile(feedPath, feedBody);
  return {
    ...plan,
    feedBody,
    feed: { ...plan.feed, localPath: feedPath, size: feedBody.length, sha256: componentBytesSha256(feedBody) },
    objects: [...plan.objects, ...objects],
    windowsUpgrade: {
      baseline: receipt.baseline,
      legacyUrl: onlineObjectUrl(tosUpdatesObjectKey(`${channel}/${deltaName}`)),
      legacySignature: deltaSignatureBytes.toString("utf8").trim(),
      url: objects[0].url,
      fallbackUrl: full.url,
    },
  };
}
