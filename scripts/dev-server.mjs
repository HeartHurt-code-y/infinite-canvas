#!/usr/bin/env bun
/**
 * Bun 默认监听 1420，独立开发窗口可使用 CANVAS_DEV_PORT。
 * 健康的项目服务直接复用。项目服务无响应时先确认进程归属，再释放端口。
 * 陌生进程占用端口时报告 PID 和命令行，由开发者决定如何处理。
 * Windows 桌面入口并行准备 FFmpeg 和 Bun 前端，确认就绪后再启动 Tauri CLI。
 */

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { devGatewaySignature, devGatewaySignatureHeader } from "./bunDevServer";

const DEFAULT_PORT = 1420;
const PORT = Number(process.env.CANVAS_DEV_PORT ?? process.env.PORT ?? DEFAULT_PORT);
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FRONTEND = join(ROOT, "scripts", "frontend.ts");
const GATEWAY_SIGNATURE = devGatewaySignature(ROOT);
const TAURI_BIN = join(ROOT, "node_modules", "@tauri-apps", "cli", "tauri.js");
const IS_WINDOWS = process.platform === "win32";
// 心跳与 HTML 编译独立，开窗口前只等待服务监听。
const PROBE_ATTEMPT_TIMEOUT_MS = 4_000;
const PROBE_BUDGET_MS = 20_000;
const PROBE_INTERVAL_MS = 500;

function capture(command) {
  try {
    const result = Bun.spawnSync(command, { stdout: "pipe", stderr: "ignore", windowsHide: true });
    return result.success ? result.stdout.toString().trim() : "";
  } catch {
    return "";
  }
}

/** 监听该端口的进程 id；端口空闲时返回 null。 */
function listeningPid(port) {
  if (IS_WINDOWS) {
    for (const line of capture(["netstat.exe", "-ano"]).split(/\r?\n/)) {
      const [protocol, local, remote, , owner] = line.trim().split(/\s+/);
      if (protocol !== "TCP" || !local?.endsWith(`:${port}`)) continue;
      // Windows represents a listener's remote endpoint as an unspecified address and port 0.
      if (remote !== "0.0.0.0:0" && remote !== "[::]:0") continue;
      const pid = Number(owner);
      if (Number.isInteger(pid) && pid > 0) return pid;
    }
    return null;
  }
  const pid = Number(capture(["lsof", "-ti", `tcp:${port}`, "-sTCP:LISTEN"]).split("\n", 1)[0]);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

/** 进程命令行；查不到返回空串。 */
function commandLineOf(pid) {
  if (IS_WINDOWS) {
    return capture([
      "powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`,
    ]);
  }
  return capture(["ps", "-p", String(pid), "-o", "args="]);
}

function isOurDevServer(commandLine) {
  const normalized = commandLine.replace(/\\/g, "/").toLowerCase();
  const scriptPath = FRONTEND.replace(/\\/g, "/").toLowerCase();
  return normalized.includes(scriptPath);
}

async function servingThisProject(child) {
  // Match WebView2's localhost address on Windows to avoid a failed first connection.
  const host = process.env.TAURI_DEV_HOST || (IS_WINDOWS ? "::1" : "127.0.0.1");
  const address = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  const url = `http://${address}:${PORT}`;
  const deadline = Date.now() + PROBE_BUDGET_MS;
  while (Date.now() < deadline) {
    if (child && (child.exitCode != null || child.signalCode != null)) return null;
    try {
      const response = await fetch(`${url}/__canvas-dev`, { signal: AbortSignal.timeout(PROBE_ATTEMPT_TIMEOUT_MS) });
      if (response.ok && await response.text() === "infinite-canvas bun") {
        return {
          url,
          stale: response.headers.get(devGatewaySignatureHeader) !== GATEWAY_SIGNATURE,
        };
      }
    } catch {
      // 端口尚未监听，等待进程就绪。
    }
    await Bun.sleep(PROBE_INTERVAL_MS);
  }
  return null;
}

function killProcessTree(pid) {
  if (IS_WINDOWS) {
    Bun.spawnSync(["taskkill.exe", "/PID", String(pid), "/T", "/F"], {
      stdout: "inherit",
      stderr: "inherit",
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // The process may already have exited.
    }
  }
}

async function waitForPortFree(timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (listeningPid(PORT) == null) return true;
    await Bun.sleep(100);
  }
  return listeningPid(PORT) == null;
}

function startBun(args) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: ROOT,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  });
  return {
    child,
    exited: child.exited.then((code) => child.signalCode == null ? code : 1),
    stop() {
      if (child.exitCode == null && child.signalCode == null) child.kill();
    },
  };
}

async function acquireFrontend() {
  const pid = listeningPid(PORT);
  if (pid != null) {
    const commandLine = commandLineOf(pid);
    if (!isOurDevServer(commandLine)) {
      throw new Error(
        `[dev-server] 端口 ${PORT} 被其他程序占用（PID ${pid}）：${commandLine || "命令行不可读"}`,
      );
    }
    const status = await servingThisProject();
    if (status != null && !status.stale) {
      console.log(
        `[dev-server] 复用 Bun 前端（PID ${pid}，${status.url}）。`,
      );
      console.log("[dev-server] 需要自己独占端口时，先运行 bun run dev:daemon:stop。");
      return null;
    }
    console.log(
      status?.stale
        ? `[dev-server] 端口 ${PORT} 上的本项目 dev server 网关代码已过期（PID ${pid}），先清理再重启。`
        : `[dev-server] 端口 ${PORT} 上的本项目 dev server 无响应（PID ${pid}），先清理再启动。`,
    );
    if (listeningPid(PORT) === pid && isOurDevServer(commandLineOf(pid))) killProcessTree(pid);
    if (!(await waitForPortFree())) {
      throw new Error(`[dev-server] 端口 ${PORT} 未能释放，请手动处理后再启动。`);
    }
  }
  console.log(`[dev-server] 启动 Bun 前端（端口 ${PORT}）`);
  return startBun([FRONTEND, "dev"]);
}

async function waitForFrontend(frontend) {
  if (await servingThisProject(frontend.child)) return;
  throw new Error(`[dev-server] Bun 前端未能在端口 ${PORT} 上启动。`);
}

async function runTauri(args) {
  const devConfig = PORT === DEFAULT_PORT ? {} : { devUrl: `http://localhost:${PORT}` };
  if (!IS_WINDOWS) {
    const config = PORT === DEFAULT_PORT ? [] : ["--config", JSON.stringify({ build: devConfig })];
    return startBun([TAURI_BIN, "dev", ...config, ...args]).exited;
  }

  // Tauri can begin as soon as the frontend and native resources are ready.
  const ffmpeg = startBun([join(ROOT, "scripts", "prepare-ffmpeg.mjs")]);
  let frontend;
  let interrupted = false;
  const stopInputs = () => {
    interrupted = true;
    ffmpeg.stop();
    frontend?.stop();
  };
  process.on("SIGINT", stopInputs);
  process.on("SIGTERM", stopInputs);
  process.on("exit", stopInputs);
  try {
    frontend = await acquireFrontend();
    const prepared = await ffmpeg.exited;
    if (interrupted || prepared !== 0) return interrupted ? 130 : prepared;
    if (frontend) await waitForFrontend(frontend);
    if (interrupted) return 130;

    const config = JSON.stringify({ build: { ...devConfig, beforeDevCommand: "" } });
    const tauri = startBun([TAURI_BIN, "dev", "--no-dev-server-wait", "--config", config, ...args]);
    if (!frontend) return await tauri.exited;
    return await Promise.race([
      tauri.exited,
      frontend.exited.then((code) => {
        if (tauri.child.exitCode == null && tauri.child.signalCode == null && tauri.child.pid) {
          killProcessTree(tauri.child.pid);
        }
        return interrupted ? 130 : code || 1;
      }),
    ]);
  } finally {
    stopInputs();
  }
}

async function main() {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
    throw new Error(`无效的开发端口：${process.env.CANVAS_DEV_PORT ?? process.env.PORT}`);
  }
  const [, , mode, ...args] = process.argv;
  if (mode === "--tauri") return runTauri(args);

  const frontend = await acquireFrontend();
  if (!frontend) return 0;
  process.on("SIGINT", frontend.stop);
  process.on("SIGTERM", frontend.stop);
  process.on("exit", frontend.stop);
  return frontend.exited;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
