import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(scriptDir, "..");
const craftScript = join(scriptDir, "craft.mjs");
const reaScript = join(scriptDir, "rea-mobile.mjs");

function findApks(dir) {
  if (!existsSync(dir)) return [];
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) results.push(...findApks(full));
    else if (entry.isFile() && /\.apk$/i.test(entry.name)) {
      results.push({ path: full, size: statSync(full).size, name: entry.name });
    }
  }
  return results;
}

function resolveTargetApk() {
  const explicit = process.argv[2];
  if (explicit) {
    const abs = resolve(explicit);
    if (!existsSync(abs)) {
      console.error(`APK 文件不存在：${abs}`);
      process.exit(1);
    }
    return abs;
  }
  const apks = findApks(join(mobileRoot, "artifacts", "apk"));
  if (apks.length === 0) {
    console.error(
      `未在 ${join(mobileRoot, "artifacts", "apk")} 下找到 .apk 文件。\n` +
        `请先将 LibTV APK 放入该目录，或连接安卓手机运行：bun run pull:adb`,
    );
    process.exit(1);
  }
  apks.sort((a, b) => {
    const aBase = a.name.toLowerCase() === "base.apk" ? 1 : 0;
    const bBase = b.name.toLowerCase() === "base.apk" ? 1 : 0;
    if (aBase !== bBase) return bBase - aBase;
    return b.size - a.size;
  });
  return apks[0].path;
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

async function runStep(name, command, args, outFile) {
  console.log(`▶ [${name}] running...`);
  const res = await runCapture(command, args);
  const content = res.stdout.trim() || res.stderr.trim();
  writeFileSync(outFile, content + "\n", "utf8");
  const parsed = parseJsonLoose(res.stdout);
  console.log(`  ${res.code === 0 ? "OK" : `EXIT ${res.code}`} -> ${outFile}`);
  return { ok: res.code === 0, parsed, raw: content };
}

const apkPath = resolveTargetApk();
const slug = basename(apkPath).replace(/\.apk$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "_");
const studyDir = join(mobileRoot, "study", `apk-${slug}`);
mkdirSync(studyDir, { recursive: true });

console.log(`目标 APK：${apkPath}`);
console.log(`输出目录：${studyDir}\n`);

// 1. Craft Anything built-in pure-Rust & engine inspections
const craftPkg = await runStep(
  "craft:android-package-show",
  "bun",
  [craftScript, "android-package-show", "--path", apkPath],
  join(studyDir, "craft-package.json"),
);
const craftComp = await runStep(
  "craft:android-components-list",
  "bun",
  [craftScript, "android-components-list", "--path", apkPath, "--limit", "500"],
  join(studyDir, "craft-components.json"),
);
const craftColors = await runStep(
  "craft:android-resources-colors",
  "bun",
  [craftScript, "android-resources-read", "--path", apkPath, "--type-name", "color", "--limit", "500"],
  join(studyDir, "craft-resources-colors.json"),
);
const craftFlutter = await runStep(
  "craft:android-flutter-identify",
  "bun",
  [craftScript, "android-flutter-identify", "--path", apkPath],
  join(studyDir, "craft-flutter.json"),
);
const craftFiles = await runStep(
  "craft:core-archive-show",
  "bun",
  [craftScript, "core-archive-show", "--path", apkPath, "--limit", "1000"],
  join(studyDir, "craft-archive-entries.json"),
);

// 2. REA (WSL) JADX & Apktool inspections
const reaPkg = await runStep(
  "rea:inspect-android-package",
  "bun",
  [reaScript, "inspect-android-package", apkPath, "--format", "json"],
  join(studyDir, "rea-android-package.json"),
);
const reaRes = await runStep(
  "rea:decode-android-resources",
  "bun",
  [reaScript, "decode-android-resources", apkPath, "--format", "json"],
  join(studyDir, "rea-android-resources.json"),
);
const reaCanvasClasses = await runStep(
  "rea:search-classes-Canvas",
  "bun",
  [reaScript, "search-android-classes", apkPath, "Canvas", "--format", "json"],
  join(studyDir, "rea-classes-canvas.json"),
);
const reaReactClasses = await runStep(
  "rea:search-classes-React",
  "bun",
  [reaScript, "search-android-classes", apkPath, "React", "--format", "json"],
  join(studyDir, "rea-classes-react.json"),
);
const reaWebClasses = await runStep(
  "rea:search-classes-WebView",
  "bun",
  [reaScript, "search-android-classes", apkPath, "WebView", "--format", "json"],
  join(studyDir, "rea-classes-webview.json"),
);

// 3. Heuristic stack fingerprint summary from collected evidence
const corpus = [craftPkg.raw, craftFiles.raw, craftComp.raw, reaPkg.raw].join("\n").toLowerCase();
const signals = {
  reactNative: /libreactnative|libreact_nativemodule|index\.android\.bundle|libfbjni/.test(corpus),
  hermes: /libhermes|hermes\.so|index\.android\.bundle\.hbc/.test(corpus),
  rnSkia: /librnskia|skia/.test(corpus),
  rnReanimated: /libreanimated|worklets/.test(corpus),
  flutter: /libflutter\.so|libapp\.so/.test(corpus),
  webviewHybrid: /webview|x5|tbs|chromium|bridge/.test(corpus),
  lottie: /lottie|\.json/.test(corpus),
};

const summary = `# LibTV APK Study Summary

- **Target APK**: \`${apkPath}\`
- **Generated At**: ${new Date().toISOString()}

## 1. Evidence Files

| Source | Artifact | Status |
| --- | --- | --- |
| Craft Anything | \`craft-package.json\` | ${craftPkg.ok ? "OK" : "FAILED"} |
| Craft Anything | \`craft-components.json\` | ${craftComp.ok ? "OK" : "FAILED"} |
| Craft Anything | \`craft-resources-colors.json\` | ${craftColors.ok ? "OK" : "FAILED"} |
| Craft Anything | \`craft-flutter.json\` | ${craftFlutter.ok ? "OK" : "FAILED"} |
| Craft Anything | \`craft-archive-entries.json\` | ${craftFiles.ok ? "OK" : "FAILED"} |
| REA (WSL) | \`rea-android-package.json\` | ${reaPkg.ok ? "OK" : "FAILED"} |
| REA (WSL) | \`rea-android-resources.json\` | ${reaRes.ok ? "OK" : "FAILED"} |
| REA (WSL) | \`rea-classes-canvas.json\` | ${reaCanvasClasses.ok ? "OK" : "FAILED"} |
| REA (WSL) | \`rea-classes-react.json\` | ${reaReactClasses.ok ? "OK" : "FAILED"} |
| REA (WSL) | \`rea-classes-webview.json\` | ${reaWebClasses.ok ? "OK" : "FAILED"} |

## 2. Rendering & Framework Signals (Auto-detected)

- React Native runtime detected: **${signals.reactNative}**
- Hermes bytecode engine detected: **${signals.hermes}**
- Skia / RNSkia detected: **${signals.rnSkia}**
- Reanimated / Worklets detected: **${signals.rnReanimated}**
- Flutter detected: **${signals.flutter}**
- WebView / JSBridge detected: **${signals.webviewHybrid}**

## 3. Recommended Next Step

1. Inspect \`craft-package.json\`, \`craft-archive-entries.json\`, and \`rea-classes-canvas.json\` to confirm whether the **Infinite Canvas** view renders inside:
   - **React Native + Skia / Reanimated / Gesture Handler** -> Recommend **React Native (Expo)** + shared Rust core (UniFFI) or TS backend adapter.
   - **Embedded WebView (mobile web canvas)** -> Recommend **Tauri 2 Mobile** directly reusing \`src-tauri/src/backend/\` Rust crate.
   - **Native Android Canvas / OpenGL / Metal** -> Evaluate RN Skia vs Tauri 2 Mobile Canvas/WebGL.
2. If \`assets/index.android.bundle\` is plain JS, recover readable modules with:
   \`bun run rea recover-javascript-sources "<extracted-bundle.js>" "<out-dir>" --format json\`
3. Capture live runtime screenshots & layout bounds via \`adb\` / Craft Anything \`adb-*\` tools for pixel-parity checks.
`;

const summaryPath = join(studyDir, "STUDY-SUMMARY.md");
writeFileSync(summaryPath, summary, "utf8");
console.log(`\n✅ 摘要报告已生成：${summaryPath}`);
