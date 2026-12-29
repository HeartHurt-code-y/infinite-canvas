import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(scriptDir, "..");
const craftScript = join(scriptDir, "craft.mjs");
const reaScript = join(scriptDir, "rea-mobile.mjs");

function resolveTargetIpa() {
  const explicit = process.argv[2];
  if (explicit) {
    const abs = resolve(explicit);
    if (!existsSync(abs)) {
      console.error(`IPA 文件不存在：${abs}`);
      process.exit(1);
    }
    return abs;
  }
  const ipaDir = join(mobileRoot, "artifacts", "ipa");
  const files = existsSync(ipaDir)
    ? readdirSync(ipaDir).filter((name) => /\.ipa$/i.test(name))
    : [];
  if (files.length === 0) {
    console.error(`未在 ${ipaDir} 下找到 .ipa 文件。请将解密后的 .ipa 放入该目录后再运行。`);
    process.exit(1);
  }
  return join(ipaDir, files[0]);
}

function runCapture(command, args) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: mobileRoot,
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
    child.on("error", (error) => resolvePromise({ code: 1, stdout, stderr: error.message }));
    child.on("close", (code) => resolvePromise({ code: code ?? 1, stdout, stderr }));
  });
}

async function runStep(name, command, args, outFile) {
  console.log(`▶ [${name}] running...`);
  const res = await runCapture(command, args);
  const content = res.stdout.trim() || res.stderr.trim();
  writeFileSync(outFile, content + "\n", "utf8");
  console.log(`  ${res.code === 0 ? "OK" : `EXIT ${res.code}`} -> ${outFile}`);
  return { ok: res.code === 0 };
}

const ipaPath = resolveTargetIpa();
const slug = basename(ipaPath).replace(/\.ipa$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "_");
const studyDir = join(mobileRoot, "study", `ipa-${slug}`);
mkdirSync(studyDir, { recursive: true });

console.log(`目标 IPA：${ipaPath}`);
console.log(`输出目录：${studyDir}\n`);

await runStep(
  "craft:core-archive-show",
  "bun",
  [craftScript, "core-archive-show", "--path", ipaPath, "--limit", "1000"],
  join(studyDir, "craft-archive-entries.json"),
);
await runStep(
  "craft:apple-plist-show",
  "bun",
  [craftScript, "apple-plist-show", "--path", ipaPath],
  join(studyDir, "craft-info-plist.json"),
);
await runStep(
  "rea:inspect-artifact",
  "bun",
  [reaScript, "inspect-artifact", ipaPath, "--format", "json"],
  join(studyDir, "rea-inspect-artifact.json"),
);

console.log(`\n✅ IPA 分析输出目录：${studyDir}`);
