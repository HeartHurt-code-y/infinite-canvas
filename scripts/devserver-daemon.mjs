/*
 * 以脱离 DSH 作业树的方式管理画布 dev server。
 *
 * 用法：bun scripts/devserver-daemon.mjs start|stop|status
 *
 * 使用独立进程，让 Bun 前端继续服务后续打开的桌面窗口。
 * 状态与日志独立于项目源码。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = Number(process.env.CANVAS_DEV_PORT ?? process.env.PORT ?? 1420);
const stateRoot = join(homedir(), ".dsh", "tmp", "canvas-devserver");
const STATE = PORT === 1420 ? stateRoot : join(stateRoot, String(PORT));
const PID_FILE = join(STATE, "devserver.pid");
const LOG_FILE = join(STATE, "devserver.log");

const isAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const status = () => {
  if (!existsSync(PID_FILE)) return { running: false, reason: "no pid file", log: LOG_FILE };
  const pid = Number(readFileSync(PID_FILE, "utf8").trim());
  const alive = Number.isInteger(pid) && isAlive(pid);
  return {
    running: alive,
    pid: alive ? pid : undefined,
    stalePid: alive ? undefined : pid,
    log: LOG_FILE,
  };
};

const command = process.argv[2] ?? "status";

if (command === "start") {
  const current = status();
  if (current.running) {
    console.log(JSON.stringify({ alreadyRunning: true, ...current }));
    process.exit(0);
  }
  mkdirSync(STATE, { recursive: true });
  const out = openSync(LOG_FILE, "w");
  const child = spawn(
    process.execPath,
    [join(ROOT, "scripts", "frontend.ts"), "dev"],
    { cwd: ROOT, detached: true, stdio: ["ignore", out, out], windowsHide: true },
  );
  child.unref();
  writeFileSync(PID_FILE, String(child.pid), "utf8");
  console.log(JSON.stringify({ started: true, pid: child.pid, port: PORT, log: LOG_FILE }));
  process.exit(0);
}

if (command === "stop") {
  const current = status();
  if (!current.running) {
    rmSync(PID_FILE, { force: true });
    console.log(JSON.stringify({ stopped: false, reason: "not running" }));
    process.exit(0);
  }
  process.kill(current.pid, "SIGTERM");
  rmSync(PID_FILE, { force: true });
  console.log(JSON.stringify({ stopped: true, pid: current.pid }));
  process.exit(0);
}

console.log(JSON.stringify(status()));
