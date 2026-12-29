// Publish only a verified native online edition. The public feed is the final mutation.
import { lstat, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertComponentRoot,
  COMPONENT_PLATFORM,
  COMPONENT_REPO_ROOT,
  componentBytesSha256,
  componentFileSha256,
} from "./runtime-resources.mjs";
import { verifyEditionRelease } from "./verify-edition-release.mjs";
import { macOnlineDeltaManifestUrl, prepareMacOnlineDelta } from "./macos-online-delta.mjs";
import { tosUpdatesObjectKey, tosUpdatesPublicBaseUrl } from "./tos-updates-config.mjs";
import { prepareWindowsOnlineUpgrade, windowsUpgradeName } from "./windows-online-upgrade.mjs";

const SHA256 = /^[a-f0-9]{64}$/;
const VERSION =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const JSON_BUDGET = 1024 * 1024;

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function exactKeys(value, expected, label) {
  requireValue(
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...expected].sort()),
    `${label} has unexpected or missing fields`,
  );
}

async function regularBytes(filename, root, budget = JSON_BUDGET) {
  await assertComponentRoot(path.dirname(filename), root);
  const info = await lstat(filename);
  requireValue(
    info.isFile() && !info.isSymbolicLink() && info.size <= budget,
    `Invalid local file: ${filename}`,
  );
  return readFile(filename);
}

function urlForKey(objectKey) {
  const prefix = `${tosUpdatesObjectKey("")}`;
  requireValue(objectKey.startsWith(prefix), "Object is outside the trusted updates prefix");
  return `${tosUpdatesPublicBaseUrl()}/${objectKey.slice(prefix.length).split("/").map(encodeURIComponent).join("/")}`;
}

function compareVersions(left, right) {
  const a = VERSION.exec(left);
  const b = VERSION.exec(right);
  requireValue(a && b, "Online feed contains an invalid semantic version");
  for (let index = 1; index <= 3; index++) {
    const delta = BigInt(a[index]) - BigInt(b[index]);
    if (delta) return delta > 0n ? 1 : -1;
  }
  if (a[4] === b[4]) return 0;
  if (!a[4]) return 1;
  if (!b[4]) return -1;
  const ai = a[4].split(".");
  const bi = b[4].split(".");
  requireValue(
    [...ai, ...bi].every(
      (value) => value && (!/^\d+$/.test(value) || value === "0" || value[0] !== "0"),
    ),
    "Invalid prerelease version",
  );
  for (let index = 0; index < Math.max(ai.length, bi.length); index++) {
    if (ai[index] === bi[index]) continue;
    if (ai[index] === undefined) return -1;
    if (bi[index] === undefined) return 1;
    const an = /^\d+$/.test(ai[index]);
    const bn = /^\d+$/.test(bi[index]);
    if (an && bn) return BigInt(ai[index]) > BigInt(bi[index]) ? 1 : -1;
    if (an !== bn) return an ? -1 : 1;
    return ai[index] > bi[index] ? 1 : -1;
  }
  return 0;
}

function updaterName(version, platform) {
  return platform === "windows-x86_64"
    ? `无限画布_${version}_x64-online-setup.exe`
    : `无限画布_${version}_${platform === "darwin-aarch64" ? "aarch64" : "x64"}-online.app.tar.gz`;
}
export function windowsOnlineUpdateName(version) {
  requireValue(VERSION.test(version), "Invalid Windows update version");
  return `无限画布_${version}_x64-online-update.exe`;
}

function assertFeed(feed, version, platformId = COMPONENT_PLATFORM, allowLegacyWindowsDelta = false) {
  const fields = ["version", "notes", "pub_date", "platforms"];
  if (platformId === "darwin-aarch64" && Object.hasOwn(feed, "macDeltaManifest")) {
    fields.push("macDeltaManifest");
    const descriptor = feed.macDeltaManifest;
    exactKeys(descriptor, ["url", "signature"], "macOS delta manifest");
    requireValue(
      descriptor.url === macOnlineDeltaManifestUrl(feed.version) &&
      typeof descriptor.signature === "string" && descriptor.signature.length > 0,
      "Online feed does not reference a signed macOS delta manifest",
    );
  }
  exactKeys(feed, fields, "Online feed");
  requireValue(
    VERSION.test(feed.version) &&
      (!version || feed.version === version) &&
      typeof feed.notes === "string" &&
      typeof feed.pub_date === "string" &&
      Number.isFinite(Date.parse(feed.pub_date)),
    "Invalid online feed identity",
  );
  exactKeys(feed.platforms, [platformId], "Online feed platforms");
  const platform = feed.platforms[platformId];
  exactKeys(platform, ["url", "signature"], "Online feed platform");
  const names = [updaterName(feed.version, platformId)];
  if (platformId === "windows-x86_64") {
    names.push(windowsUpgradeName(feed.version));
    if (allowLegacyWindowsDelta) names.push(windowsOnlineUpdateName(feed.version));
  }
  requireValue(
    names.some((name) => platform.url ===
      `${tosUpdatesPublicBaseUrl()}/${platformId}-online/${encodeURIComponent(name)}`) &&
      typeof platform.signature === "string" &&
      platform.signature.length > 0 &&
      !platform.resourceManifest &&
      !platform.requiresRuntimeComponents,
    "Feed does not reference the dedicated online installer",
  );
}

async function assertLocalObject(entry, root) {
  await assertComponentRoot(path.dirname(entry.localPath), root);
  const info = await lstat(entry.localPath);
  requireValue(
    info.isFile() &&
      !info.isSymbolicLink() &&
      info.size === entry.size &&
      (await componentFileSha256(entry.localPath)) === entry.sha256,
    `Local upload object changed or is invalid: ${entry.objectKey}`,
  );
}

/** Build a reviewable plan after the full installer/signature/native pins/resource-table verifier. */
export async function prepareOnlinePublication({
  distributionDirectory,
  root = COMPONENT_REPO_ROOT,
  platform = COMPONENT_PLATFORM,
  verifyRelease = verifyEditionRelease,
}) {
  requireValue(
    ["windows-x86_64", "darwin-aarch64", "darwin-x86_64"].includes(platform),
    "Unsupported online publication platform",
  );
  const channel = `${platform}-online`;
  const isMac = platform.startsWith("darwin-");
  root = path.resolve(root);
  const directory = path.resolve(root, distributionDirectory);
  const relative = path.relative(root, directory).split(path.sep).join("/");
  const matched = /^\.cache\/tauri-editions\/online\/artifacts\/([^/]+)$/.exec(relative);
  requireValue(
    matched && VERSION.test(matched[1]),
    "Online publication requires the exact online/version artifact directory",
  );
  const version = matched[1];
  const manifestPath = path.join(directory, "publish-manifest.json");
  const originalManifest = await regularBytes(manifestPath, root);
  const verification = await verifyRelease({
    distributionDirectory: directory,
    root,
    platform,
    requireSourceFreshness: true,
  });
  requireValue(
    verification?.verified === true &&
      verification.edition === "online" &&
      verification.applicationVersion === version &&
      verification.platform === platform &&
      verification.channel === channel &&
      verification.publishManifestVerified === true &&
      verification.sourceFreshnessVerified === true &&
      SHA256.test(verification.sourceFingerprint) &&
      (isMac
        ? Number.isSafeInteger(verification.bundleResourceCount) &&
          verification.bundleResourceCount > 0 &&
          verification.macos?.codeSignatureVerified === true &&
          verification.macos.architectureVerified === true &&
          verification.macos.updateArchiveBytesVerified === true &&
          (!verification.macos.dmg ||
            (verification.macos.dmg.dmgVerified === true &&
              verification.macos.dmg.applicationBytesVerified === true &&
              verification.macos.dmg.codeSignatureVerified === true &&
              verification.macos.dmg.installationHelpersVerified === true &&
              SHA256.test(verification.macos.dmg.sha256))) &&
          verification.macos.pkg?.pkgVerified === true &&
          verification.macos.pkg.applicationBytesVerified === true &&
          verification.macos.pkg.codeSignatureVerified === true &&
          verification.macos.pkg.postinstallVerified === true &&
          verification.macos.pkg.packageVersion === version &&
          verification.macos.pkg.packageIdentifier ===
            "com.infinitecanvas.desktop.online-installer" &&
          SHA256.test(verification.macos.pkg.sha256)
        : Number.isSafeInteger(verification.nsisResourceCount) &&
          verification.nsisResourceCount > 0) &&
      verification.installer?.updaterSignatureVerified === true,
    "Publication requires successful full online release verification",
  );
  requireValue(
    originalManifest.equals(await regularBytes(manifestPath, root)),
    "Publish manifest changed during release verification",
  );
  const manifest = JSON.parse(originalManifest);
  exactKeys(
    manifest,
    ["schemaVersion", "edition", "applicationVersion", "platform", "channel", "feed", "artifacts"],
    "Publish manifest",
  );
  requireValue(
    manifest.schemaVersion === 1 &&
      manifest.edition === "online" &&
      manifest.applicationVersion === version &&
      manifest.platform === platform &&
      manifest.channel === channel,
    "Publish manifest identity changed or does not match the verified release",
  );
  exactKeys(manifest.feed, ["localPath", "objectKey", "url"], "Publish feed");
  requireValue(
    manifest.feed.localPath === path.join(directory, "latest.json") &&
      manifest.feed.objectKey === tosUpdatesObjectKey(`${channel}/latest.json`) &&
      manifest.feed.url === urlForKey(manifest.feed.objectKey),
    "Feed path escapes the dedicated online channel",
  );
  const objects = [];
  const installerName = updaterName(version, platform);
  const artifactPaths = isMac
    ? [
        `macos/${installerName}`,
        `macos/${installerName}.sig`,
        ...(verification.macos.dmg
          ? [`dmg/无限画布_${version}_${platform === "darwin-aarch64" ? "aarch64" : "x64"}-online.dmg`]
          : []),
        `pkg/无限画布_${version}_${platform === "darwin-aarch64" ? "aarch64" : "x64"}-online.pkg`,
        "helper/install-macos.sh",
      ]
    : [`nsis/${installerName}`, `nsis/${installerName}.sig`];
  requireValue(
    Array.isArray(manifest.artifacts) && manifest.artifacts.length === artifactPaths.length,
    "Publish exactly the native edition artifacts",
  );
  for (const artifact of manifest.artifacts) {
    exactKeys(
      artifact,
      ["path", "size", "sha256", "localPath", "objectKey", "url"],
      "Publish artifact",
    );
    const expectedName =
      isMac && artifact.path === "helper/install-macos.sh"
        ? `install-macos-${version}.sh`
        : path.basename(artifact.path);
    requireValue(
      artifactPaths.includes(artifact.path) &&
        artifact.localPath === path.join(directory, artifact.path) &&
        artifact.objectKey === tosUpdatesObjectKey(`${channel}/${expectedName}`) &&
        artifact.url === urlForKey(artifact.objectKey) &&
        SHA256.test(artifact.sha256) &&
        Number.isSafeInteger(artifact.size) &&
        artifact.size > 0,
      "Artifact upload is outside the dedicated online channel",
    );
    objects.push({
      ...artifact,
      contentType: /\.(sig|sh)$/.test(expectedName) ? "text/plain" : "application/octet-stream",
    });
  }
  requireValue(
    new Set(objects.map(({ objectKey }) => objectKey)).size === objects.length &&
      objects.some(({ objectKey }) => objectKey.endsWith(`/${installerName}`)) &&
      objects.some(({ objectKey }) => objectKey.endsWith(`/${installerName}.sig`)),
    "Duplicate or missing online publication objects",
  );
  const feedBody = await regularBytes(manifest.feed.localPath, root);
  const feed = JSON.parse(feedBody);
  assertFeed(feed, version, platform);
  const signature = (
    await regularBytes(
      path.join(directory, `${isMac ? "macos" : "nsis"}/${installerName}.sig`),
      root,
    )
  )
    .toString("utf8")
    .trim();
  requireValue(
    feed.platforms[platform].signature === signature,
    "Feed signature changed after verification",
  );
  for (const entry of objects) await assertLocalObject(entry, root);
  return {
    schemaVersion: 1,
    edition: "online",
    applicationVersion: version,
    platform,
    channel,
    directory,
    root,
    objects,
    feed: { ...manifest.feed, size: feedBody.length, sha256: componentBytesSha256(feedBody) },
    feedBody,
    verification,
  };
}

async function defaultTransportFactory(options) {
  const { createOnlineUpdateTransport } = await import("./online-update-transport.mjs");
  return createOnlineUpdateTransport(options);
}

function assertRemoteFeed(remote, platform) {
  if (!remote) return;
  requireValue(
    Buffer.isBuffer(remote.body) &&
      remote.body.length > 0 &&
      remote.body.length <= JSON_BUDGET &&
      typeof remote.etag === "string" &&
      remote.etag.length > 0,
    "Existing online feed lacks a bounded body or concurrency ETag",
  );
  assertFeed(JSON.parse(remote.body), undefined, platform, true);
}

function sameRemoteFeed(a, b) {
  return (!a && !b) || Boolean(a && b && a.etag === b.etag && a.body.equals(b.body));
}

async function verifiedPublicObject(transport, entry) {
  const actual = await transport.verifyPublicObject({
    url: entry.url,
    expectedSize: entry.size,
    expectedSha256: entry.sha256,
  });
  requireValue(
    actual?.size === entry.size && actual.sha256 === entry.sha256,
    `Public object SHA/size mismatch: ${entry.objectKey}`,
  );
}

async function publishImmutable(transport, entry, onProgress) {
  const existing = await transport.headObject({ objectKey: entry.objectKey });
  if (existing) {
    requireValue(
      existing.size === entry.size && (!existing.sha256 || existing.sha256 === entry.sha256),
      `Immutable same-version object conflicts with this release: ${entry.objectKey}`,
    );
    await verifiedPublicObject(transport, entry);
    onProgress({ phase: "reused", objectKey: entry.objectKey, size: entry.size });
    return "reused";
  }
  try {
    await transport.putObject({
      objectKey: entry.objectKey,
      ...(entry.localPath ? { localPath: entry.localPath } : { body: entry.body }),
      contentType: entry.contentType,
      metadata: { sha256: entry.sha256 },
      ifNoneMatch: "*",
    });
  } catch (error) {
    // A concurrent identical immutable upload may win the conditional create.
    if (error.code !== "PRECONDITION_FAILED") throw error;
    const winner = await transport.headObject({ objectKey: entry.objectKey });
    requireValue(
      winner && winner.size === entry.size && (!winner.sha256 || winner.sha256 === entry.sha256),
      `Concurrent immutable upload conflicts: ${entry.objectKey}`,
    );
    await verifiedPublicObject(transport, entry);
    onProgress({ phase: "reused", objectKey: entry.objectKey, size: entry.size });
    return "reused";
  }
  await verifiedPublicObject(transport, entry);
  onProgress({ phase: "uploaded", objectKey: entry.objectKey, size: entry.size });
  return "uploaded";
}

/** Publication credentials are only loaded after the release and delta have been verified. */
export async function publishOnlineEdition({
  distributionDirectory,
  root = COMPONENT_REPO_ROOT,
  platform = COMPONENT_PLATFORM,
  transportFactory = defaultTransportFactory,
  verifyRelease = verifyEditionRelease,
  dryRun = false,
  packageOnly = false,
  updaterOnly = false,
  windowsDeltaDirectory,
  repairWindowsFeed = false,
  onProgress = () => {},
}) {
  const plan = await prepareOnlinePublication({
    distributionDirectory,
    root,
    platform,
    verifyRelease,
  });
  if (!windowsDeltaDirectory && plan.platform === "windows-x86_64") {
    const candidate = path.join(plan.root, ".cache/release-validation", plan.applicationVersion, "windows-delta");
    const receipt = await lstat(path.join(candidate, "prepared.json")).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (receipt) windowsDeltaDirectory = candidate;
  }
  const windowsUpgrade = windowsDeltaDirectory
    ? await prepareWindowsOnlineUpgrade(plan, windowsDeltaDirectory, windowsOnlineUpdateName(plan.applicationVersion))
    : null;
  const macDelta = plan.platform === "darwin-aarch64" && !packageOnly
    ? await prepareMacOnlineDelta(plan)
    : null;
  try {
    return await publishVerifiedOnlinePlan({
      plan: windowsUpgrade ?? macDelta?.plan ?? plan, transportFactory, verifyRelease,
      dryRun, packageOnly, updaterOnly, repairWindowsFeed, onProgress,
    });
  } finally {
    await macDelta?.dispose();
  }
}

export async function publishVerifiedOnlinePlan({
  plan,
  transportFactory = defaultTransportFactory,
  verifyRelease,
  dryRun = false,
  packageOnly = false,
  updaterOnly = false,
  repairWindowsFeed = false,
  onProgress = () => {},
}) {
  const feed = JSON.parse(plan.feedBody);
  assertFeed(feed, plan.applicationVersion, plan.platform);
  requireValue(!repairWindowsFeed || (plan.platform === "windows-x86_64" && plan.windowsUpgrade),
    "Windows feed repair requires a verified Windows differential with a full installer fallback");
  if (plan.platform === "windows-x86_64") {
    const selected = feed.platforms[plan.platform];
    const full = plan.objects.find(({ path }) => path === plan.verification.installer.path);
    const upgrade = plan.windowsUpgrade;
    requireValue(full && (selected.url === full.url || (
      upgrade?.url === selected.url && upgrade.fallbackUrl === full.url &&
      plan.objects.some(({ url }) => url === upgrade.url) &&
      plan.objects.some(({ url }) => url === upgrade.url + ".sig")
    )), "Windows online updates require a verified full installer reachable from the feed");
    requireValue(plan.objects.some(({ url }) => url === full.url + ".sig"),
      "Windows online updates require the signed full installer");
  }
  requireValue(!packageOnly || plan.platform.startsWith("darwin-"), "PKG-only publication requires macOS");
  requireValue(!(packageOnly && updaterOnly), "PKG-only and updater-only publication are mutually exclusive");
  requireValue(!updaterOnly || plan.platform.startsWith("darwin-"), "Updater-only publication requires macOS");
  requireValue(packageOnly || !plan.platform.startsWith("darwin-") ||
    (plan.macDelta && feed.macDeltaManifest &&
      plan.deltaObjects?.some((entry) => entry.url === feed.macDeltaManifest.url)),
    "macOS online feed publication requires a verified Apple Silicon delta");
  const nativeObjects = packageOnly
    ? plan.objects.filter((entry) => entry.localPath?.endsWith(".pkg"))
    : updaterOnly
      ? plan.objects.filter((entry) => /\.app\.tar\.gz(?:\.sig)?$/.test(entry.localPath ?? ""))
      : plan.objects;
  requireValue(!updaterOnly || nativeObjects.length === 2, "Updater-only publication requires one archive and its signature");
  requireValue(!packageOnly || nativeObjects.length === 1, "PKG-only publication requires exactly one verified installer");
  const objects = [...nativeObjects, ...(plan.deltaObjects ?? [])];
  const report = {
    schemaVersion: 1,
    edition: plan.edition,
    applicationVersion: plan.applicationVersion,
    platform: plan.platform,
    channel: plan.channel,
    dryRun,
    packageOnly,
    updaterOnly,
    ...(plan.macDelta ? { macDelta: plan.macDelta } : {}),
    ...(plan.windowsUpgrade ? { windowsDeltaBaseline: plan.windowsUpgrade.baseline } : {}),
    objects: objects.map(({ objectKey, url, size, sha256 }) => ({
      objectKey,
      url,
      size,
      sha256,
    })),
    feed: packageOnly ? null : {
      objectKey: plan.feed.objectKey,
      url: plan.feed.url,
      size: plan.feed.size,
      sha256: plan.feed.sha256,
    },
  };
  if (dryRun)
    return {
      ...report,
      published: false,
      localReleaseVerified: true,
    };
  const transport = await transportFactory({ root: plan.root, platform: plan.platform });
  for (const method of ["readObject", "headObject", "putObject", "verifyPublicObject"])
    requireValue(typeof transport?.[method] === "function", `Online transport lacks ${method}`);
  const previous = packageOnly ? null : await transport.readObject({
    objectKey: plan.feed.objectKey,
    maxBytes: JSON_BUDGET,
  });
  assertRemoteFeed(previous, plan.platform);
  if (plan.requiredPreviousFeedSha256) {
    requireValue(
      previous && componentBytesSha256(previous.body) === plan.requiredPreviousFeedSha256,
      "The macOS online feed changed after staging the delta",
    );
  }
  if (plan.requiredPreviousVersion) {
    requireValue(
      previous && (JSON.parse(previous.body).version === plan.requiredPreviousVersion || previous.body.equals(plan.feedBody)),
      "The online feed is no longer on the verified incremental-update baseline",
    );
  }
  if (previous) {
    const previousFeed = JSON.parse(previous.body);
    const comparison = compareVersions(plan.applicationVersion, previousFeed.version);
    requireValue(comparison >= 0, "Refusing to downgrade the online update channel");
    const previousArtifact = previousFeed.platforms[plan.platform];
    const repairsCurrentDelta = repairWindowsFeed && comparison === 0 &&
      previousFeed.version === plan.applicationVersion &&
      previousArtifact.url === plan.windowsUpgrade.legacyUrl &&
      previousArtifact.signature === plan.windowsUpgrade.legacySignature;
    requireValue(
      comparison !== 0 || previous.body.equals(plan.feedBody) || repairsCurrentDelta,
      "Existing same-version online feed has different content; release a new version",
    );
    requireValue(!repairWindowsFeed || comparison === 0,
      "Windows feed repair only applies to the currently published version");
  } else {
    requireValue(!repairWindowsFeed, "Windows feed repair requires an existing feed");
  }
  const outcomes = [];
  for (const entry of objects) {
    await assertLocalObject(entry, plan.root);
    outcomes.push(await publishImmutable(transport, entry, onProgress));
  }
  // Uploading the installer can take time. Re-run source freshness and
  // installer verification before the only mutable release pointer is touched.
  const finalVerification = await verifyRelease({
    distributionDirectory: plan.directory,
    root: plan.root,
    platform: plan.platform,
    requireSourceFreshness: true,
  });
  requireValue(
    finalVerification?.verified === true &&
      finalVerification.edition === "online" &&
      finalVerification.applicationVersion === plan.applicationVersion &&
      finalVerification.platform === plan.platform &&
      (plan.platform === "windows-x86_64" ||
        (finalVerification.bundleResourceCount === plan.verification.bundleResourceCount &&
          finalVerification.macos?.codeSignatureVerified === true &&
          finalVerification.macos.architectureVerified === true &&
          finalVerification.macos.updateArchiveBytesVerified === true &&
          finalVerification.macos.dmg?.sha256 === plan.verification.macos.dmg?.sha256 &&
          (!plan.verification.macos.dmg ||
            (finalVerification.macos.dmg.dmgVerified === true &&
              finalVerification.macos.dmg.applicationBytesVerified === true &&
              finalVerification.macos.dmg.codeSignatureVerified === true &&
              finalVerification.macos.dmg.installationHelpersVerified === true)) &&
          finalVerification.macos.pkg?.pkgVerified === true &&
          finalVerification.macos.pkg.applicationBytesVerified === true &&
          finalVerification.macos.pkg.codeSignatureVerified === true &&
          finalVerification.macos.pkg.postinstallVerified === true &&
          finalVerification.macos.pkg.packageVersion === plan.applicationVersion &&
          finalVerification.macos.pkg.packageIdentifier ===
            plan.verification.macos.pkg.packageIdentifier &&
          finalVerification.macos.pkg.sha256 === plan.verification.macos.pkg.sha256)) &&
      finalVerification.installer?.sha256 === plan.verification.installer.sha256 &&
      finalVerification.installer?.updaterSignatureVerified === true &&
      finalVerification.executable.sha256 === plan.verification.executable.sha256 &&
      finalVerification.sourceFreshnessVerified === true &&
      finalVerification.sourceFingerprint === plan.verification.sourceFingerprint,
    "Release changed during upload; online feed was not modified",
  );
  if (packageOnly)
    return {
      ...report,
      published: true,
      feedChanged: false,
      uploadedObjectCount: outcomes.filter((value) => value === "uploaded").length,
      reusedObjectCount: outcomes.filter((value) => value === "reused").length,
      publicObjectsVerified: true,
    };
  // The original feed bytes stay fixed even if a local build runs concurrently.
  requireValue(
    plan.feedBody.equals(await regularBytes(plan.feed.localPath, plan.root)),
    "Local feed changed during publication",
  );
  const current = await transport.readObject({
    objectKey: plan.feed.objectKey,
    maxBytes: JSON_BUDGET,
  });
  assertRemoteFeed(current, plan.platform);
  requireValue(
    sameRemoteFeed(previous, current),
    "Online feed changed concurrently; payloads are safe but the channel was not modified",
  );
  if (previous?.body.equals(plan.feedBody)) {
    await verifiedPublicObject(transport, plan.feed);
    return {
      ...report,
      published: true,
      feedChanged: false,
      uploadedObjectCount: outcomes.filter((value) => value === "uploaded").length,
      reusedObjectCount: outcomes.filter((value) => value === "reused").length,
      publicObjectsVerified: true,
    };
  }
  let backup = null;
  if (previous) {
    const sha256 = componentBytesSha256(previous.body);
    const objectKey = tosUpdatesObjectKey(`${plan.channel}/backups/${sha256}.json`);
    backup = {
      objectKey,
      url: urlForKey(objectKey),
      size: previous.body.length,
      sha256,
      body: previous.body,
      contentType: "application/json",
    };
    await publishImmutable(transport, backup, onProgress);
  }
  // Compare-and-swap protects another publisher even after the pre-commit re-read.
  let commitStarted = false;
  try {
    commitStarted = true;
    await transport.putObject({
      objectKey: plan.feed.objectKey,
      body: plan.feedBody,
      contentType: "application/json",
      metadata: { sha256: plan.feed.sha256 },
      ...(previous ? { ifMatch: previous.etag } : { ifNoneMatch: "*" }),
    });
    await verifiedPublicObject(transport, plan.feed);
    const confirmed = await transport.readObject({
      objectKey: plan.feed.objectKey,
      maxBytes: JSON_BUDGET,
    });
    assertRemoteFeed(confirmed, plan.platform);
    requireValue(
      confirmed && confirmed.body.equals(plan.feedBody),
      "Online feed origin read-back does not match the committed release",
    );
  } catch (error) {
    if (error.code === "PRECONDITION_FAILED")
      throw new Error("Online feed changed concurrently; conditional commit was rejected", {
        cause: error,
      });
    const failure = new Error(
      "Online feed commit could not be confirmed; inspect the dedicated channel before retrying or restoring its backup",
      { cause: error },
    );
    failure.code = commitStarted ? "FEED_COMMIT_UNCONFIRMED" : "FEED_NOT_COMMITTED";
    failure.feedUrl = plan.feed.url;
    failure.backup = backup
      ? { objectKey: backup.objectKey, url: backup.url, sha256: backup.sha256 }
      : null;
    throw failure;
  }
  onProgress({ phase: "feed-committed", objectKey: plan.feed.objectKey, size: plan.feed.size });
  return {
    ...report,
    published: true,
    feedChanged: true,
    uploadedObjectCount: outcomes.filter((value) => value === "uploaded").length,
    reusedObjectCount: outcomes.filter((value) => value === "reused").length,
    publicObjectsVerified: true,
    previousFeedBackup: backup
      ? { objectKey: backup.objectKey, url: backup.url, size: backup.size, sha256: backup.sha256 }
      : null,
  };
}

export function parseOnlinePublishArgs(args) {
  const distributionAt = args.indexOf("--distribution-dir");
  const windowsDeltaAt = args.indexOf("--windows-delta-dir");
  const windowsDeltaDirectory = windowsDeltaAt === -1 ? undefined : args[windowsDeltaAt + 1];
  const repairWindowsFeed = args.includes("--repair-windows-feed");
  const dryRun = args.includes("--dry-run");
  const packageOnly = args.includes("--package-only");
  const updaterOnly = args.includes("--updater-only");
  requireValue(
    distributionAt >= 0 &&
      args[distributionAt + 1] &&
      !args[distributionAt + 1].startsWith("--") &&
      (windowsDeltaAt === -1 || (windowsDeltaDirectory && !windowsDeltaDirectory.startsWith("--"))) &&
      (!repairWindowsFeed || !(packageOnly || updaterOnly)) &&
      (!windowsDeltaDirectory || !(packageOnly || updaterOnly)) &&
      args.length === 2 + (dryRun ? 1 : 0) + (packageOnly ? 1 : 0) + (updaterOnly ? 1 : 0) +
        (windowsDeltaDirectory ? 2 : 0) + (repairWindowsFeed ? 1 : 0) &&
      !(packageOnly && updaterOnly) &&
      args.filter((argument) => argument === "--distribution-dir").length === 1 &&
      args.filter((argument) => argument === "--package-only").length <= 1 &&
      args.filter((argument) => argument === "--updater-only").length <= 1 &&
      args.filter((argument) => argument === "--windows-delta-dir").length <= 1 &&
      args.filter((argument) => argument === "--repair-windows-feed").length <= 1 &&
      args.filter((argument) => argument === "--dry-run").length <= 1,
    "Usage: bun scripts/publish-online-updates.mjs --distribution-dir .cache/tauri-editions/online/artifacts/{version} [--dry-run] [--package-only | --updater-only | [--windows-delta-dir path] [--repair-windows-feed]]",
  );
  return {
    distributionDirectory: args[distributionAt + 1], dryRun, packageOnly, updaterOnly,
    windowsDeltaDirectory, repairWindowsFeed,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  publishOnlineEdition({
    ...parseOnlinePublishArgs(process.argv.slice(2)),
    onProgress: (event) => console.log(JSON.stringify(event)),
  })
    .then((report) => console.log(JSON.stringify(report, null, 2)))
    .catch((error) => {
      console.error(`[online-publish] ${error.message}`);
      process.exitCode = 1;
    });
}
