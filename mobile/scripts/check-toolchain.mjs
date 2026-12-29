import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(scriptDir, "..");
const craftScript = join(scriptDir, "craft.mjs");
const reaScript = join(scriptDir, "rea-mobile.mjs");

function runCapture(command, args, opts = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: opts.cwd || mobileRoot,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (d) => {
      stdout += d;
    });
    child.stderr.setEncoding("utf8").on("data", (d) => {
      stderr += d;
    });
    child.on("error", (error) => {
      resolvePromise({ code: 1, stdout, stderr: `${stderr}\n${error.message}`.trim() });
    });
    child.on("close", (code) => {
      resolvePromise({ code: code ?? 1, stdout, stderr });
    });
  });
}

function parseJsonLoose(raw) {
  const cleaned = raw.replace(/^\uFEFF/, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

console.log("=== 1. Craft Anything (Windows) ===");
const craftVer = await runCapture("bun", [craftScript, "--version"]);
console.log(`version : ${craftVer.stdout.trim() || craftVer.stderr.trim()}`);

const craftDoctor = await runCapture("bun", [craftScript, "doctor"]);
const craftDoctorJson = parseJsonLoose(craftDoctor.stdout);
const craftEngines = {};
if (craftDoctorJson?.checks) {
  for (const check of craftDoctorJson.checks) {
    if (check.name === "binary" || check.name.startsWith("engine:")) {
      craftEngines[check.name] = check.status;
      if (["binary", "engine:adb", "engine:jadx", "engine:apktool", "engine:java", "engine:chromium"].includes(check.name)) {
        console.log(`  [${check.status.toUpperCase()}] ${check.name}: ${check.message}`);
      }
    }
  }
} else {
  console.error("  [FAIL] Unable to parse craft-anything-cli doctor output");
}

const craftSettings = parseJsonLoose((await runCapture("bun", [craftScript, "settings-show"])).stdout);
console.log(`  deep_mode: ${craftSettings?.result?.settings?.deep_mode}`);

console.log("\n=== 2. REA Mobile (WSL Ubuntu-24.04) ===");
const reaVer = await runCapture("bun", [reaScript, "--version"]);
console.log(`version : ${reaVer.stdout.trim() || reaVer.stderr.trim()}`);

const reaDoctor = await runCapture("bun", [reaScript, "doctor", "--format", "json"]);
const reaDoctorJson = parseJsonLoose(reaDoctor.stdout);
const reaChecks = {};
if (reaDoctorJson?.checks) {
  for (const check of reaDoctorJson.checks) {
    reaChecks[check.name] = check;
    if (["node", "host", "jadx"].includes(check.name)) {
      console.log(`  [${check.ok ? "OK" : "FAIL"}] ${check.name}: ${check.detail || check.classification}`);
    }
  }
} else {
  console.error("  [FAIL] Unable to parse rea doctor output");
}

const wslBins = await runCapture("wsl.exe", [
  "-d",
  process.env.REA_WSL_DISTRO || "Ubuntu-24.04",
  "--exec",
  "/bin/sh",
  "-c",
  '. "$HOME/.local/bin/rea-mobile-env.sh" 2>/dev/null || true; echo "JAVA=$(java -version 2>&1 | head -n 1)"; echo "JAVAC=$(javac -version 2>&1)"; echo "APKTOOL=$(apktool --version 2>&1)"; echo "ADB=$(adb version 2>&1 | head -n 1)"; echo "JADX_JAR=$REA_JADX_MCP_JAR"; echo "WAKARU=$REA_WAKARU_COMMAND"',
]);
for (const line of wslBins.stdout.trim().split(/\r?\n/)) {
  if (line.trim()) console.log(`  ${line}`);
}

console.log("\n=== 3. Artifacts Inventory ===");
const apkDir = join(mobileRoot, "artifacts", "apk");
const ipaDir = join(mobileRoot, "artifacts", "ipa");
const shotsDir = join(mobileRoot, "artifacts", "screenshots", "appstore");
console.log(`  APK dir        : ${apkDir} (${existsSync(apkDir) ? "ready" : "missing"})`);
console.log(`  IPA dir        : ${ipaDir} (${existsSync(ipaDir) ? "ready" : "missing"})`);
console.log(`  AppStore shots : ${shotsDir} (${existsSync(shotsDir) ? "ready" : "missing"})`);

const requiredCraftOk = ["binary", "engine:adb", "engine:jadx", "engine:apktool", "engine:java"].every(
  (k) => craftEngines[k] === "ok",
);
const requiredReaOk = Boolean(reaChecks.node?.ok && reaChecks.jadx?.ok);

console.log("\n=== Summary ===");
console.log(`  Craft Anything Mobile Analysis : ${requiredCraftOk ? "READY" : "INCOMPLETE"}`);
console.log(`  REA Mobile Analysis (WSL)      : ${requiredReaOk ? "READY" : "INCOMPLETE"}`);

if (!requiredCraftOk || !requiredReaOk) {
  process.exitCode = 1;
}
