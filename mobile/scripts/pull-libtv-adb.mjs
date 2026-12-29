import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const mobileRoot = resolve(scriptDir, "..");
const outDir = join(mobileRoot, "artifacts", "apk");
const pkgName = process.argv[2] || "com.liblib.libtv";

mkdirSync(outDir, { recursive: true });

function runCapture(command, args) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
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

const adb = "adb";
const devRes = await runCapture(adb, ["devices"]);
if (devRes.code !== 0) {
  console.error("ADB 执行失败，请先确认已安装并在 PATH 中：", devRes.stderr);
  process.exit(1);
}

const devices = devRes.stdout
  .split(/\r?\n/)
  .slice(1)
  .map((line) => line.trim())
  .filter((line) => line && /\tdevice$/.test(line))
  .map((line) => line.split(/\s+/)[0]);

if (devices.length === 0) {
  console.error("未检测到已授权连接的安卓设备。请开启 USB 调试并授权电脑后重试。\n原始输出：\n" + devRes.stdout);
  process.exit(1);
}

const serial = process.env.ANDROID_SERIAL || devices[0];
console.log(`使用设备：${serial}，查找包名：${pkgName}`);

const pathsRes = await runCapture(adb, ["-s", serial, "shell", "pm", "path", pkgName]);
const remotePaths = pathsRes.stdout
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter((line) => line.startsWith("package:"))
  .map((line) => line.replace(/^package:/, ""));

if (remotePaths.length === 0) {
  console.error(`设备上未找到包 ${pkgName}。请先在手机应用商店安装 LibTV 后重试。`);
  process.exit(1);
}

const pkgDir = join(outDir, pkgName);
mkdirSync(pkgDir, { recursive: true });

for (const remotePath of remotePaths) {
  const fileName = remotePath.split("/").pop() || "base.apk";
  const localPath = join(pkgDir, fileName);
  console.log(`拉取 ${remotePath} -> ${localPath}`);
  const pullRes = await runCapture(adb, ["-s", serial, "pull", remotePath, localPath]);
  if (pullRes.code !== 0) {
    console.error(`拉取失败：${pullRes.stderr || pullRes.stdout}`);
    process.exit(1);
  }
}

console.log(`\n完成！已拉取 ${remotePaths.length} 个 APK 文件到：${pkgDir}`);
console.log(`下一步执行：bun run study:apk "${join(pkgDir, "base.apk")}"`);
