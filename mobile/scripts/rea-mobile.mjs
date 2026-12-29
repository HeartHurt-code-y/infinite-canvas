import { spawn } from "node:child_process";

const args = process.argv.slice(2);

const wslRea = [
  "/bin/sh",
  "-c",
  [
    'if [ -f "$HOME/.local/bin/rea-mobile-env.sh" ]; then . "$HOME/.local/bin/rea-mobile-env.sh"; fi',
    'export PATH="$HOME/.local/bin:$HOME/.local/jdk/bin:$HOME/.bun/bin:$PATH"',
    'export REA_WAKARU_COMMAND="${REA_WAKARU_COMMAND:-/opt/rea-tools/wakaru/wakaru}"',
    'if [ -f "$HOME/.local/share/rea/android/jadx-headless-mcp-0.7.1-all.jar" ]; then export REA_JADX_MCP_JAR="${REA_JADX_MCP_JAR:-$HOME/.local/share/rea/android/jadx-headless-mcp-0.7.1-all.jar}"; fi',
    'if [ -d "$HOME/.local/jdk" ]; then export JAVA_HOME="${JAVA_HOME:-$HOME/.local/jdk}"; fi',
    'exec bun --bun "$@"',
  ].join("; "),
  "rea-mobile",
  "/home/rea/rea-runtime/node_modules/rea-agents/scripts/rea.mjs",
];

function capture(command, commandArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, commandArgs, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (data) => {
      stdout += data;
    });
    child.stderr.setEncoding("utf8").on("data", (data) => {
      stderr += data;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) reject(new Error(stderr.trim() || `${command} exited with ${code}`));
      else resolve(stdout.trim());
    });
  });
}

async function convertArgForWsl(distro, arg) {
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(arg)) {
    const normalized = arg.replace(/\\/g, "/");
    return capture("wsl.exe", ["-d", distro, "--exec", "wslpath", "-a", "-u", normalized]);
  }
  return arg;
}

try {
  let command = process.env.REA_COMMAND || "rea";
  let commandArgs = args;
  if (process.platform === "win32") {
    const distro = process.env.REA_WSL_DISTRO || "Ubuntu-24.04";
    const converted = await Promise.all(args.map((arg) => convertArgForWsl(distro, arg)));
    command = "wsl.exe";
    commandArgs = ["-d", distro, "--exec", ...wslRea, ...converted];
  }
  const child = spawn(command, commandArgs, { stdio: "inherit", windowsHide: true });
  child.on("error", (error) => {
    console.error(`REA Mobile 启动失败：${error.message}`);
    process.exitCode = 1;
  });
  child.on("close", (code) => {
    process.exitCode = code ?? 1;
  });
} catch (error) {
  console.error(`REA Mobile 路径转换失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
