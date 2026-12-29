import { createServer } from "node:net";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEV_SERVER_PORT = Number(process.env.CANVAS_DEV_PORT ?? 1420);
const FRONTEND_SCRIPT = join(ROOT, "scripts", "frontend.ts");
const TAURI_E2E_EXE = join(ROOT, "src-tauri", "target-e2e", "debug", "infinite-canvas.exe");
const TAURI_DEBUG_EXE = join(ROOT, "src-tauri", "target", "debug", "infinite-canvas.exe");

function resolveTauriExecutable(): string {
  const override = process.env.E2E_TAURI_BIN?.trim();
  if (override && existsSync(override)) return override;
  if (existsSync(TAURI_E2E_EXE)) return TAURI_E2E_EXE;
  if (existsSync(TAURI_DEBUG_EXE)) return TAURI_DEBUG_EXE;
  throw new Error(`未找到已构建的桌面端可执行文件：${TAURI_E2E_EXE} 或 ${TAURI_DEBUG_EXE}`);
}

export interface DesktopE2EOptions {
  readonly env?: Record<string, string>;
}

export interface DesktopE2EContext {
  readonly browser: Browser;
  readonly page: Page;
  readonly cdpPort: number;
  readonly isolatedDataDir: string;
  close(): Promise<void>;
}

async function allocateFreePort(): Promise<number> {
  return await new Promise<number>((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("无法分配空闲 CDP 端口")));
        return;
      }
      const { port } = addr;
      server.close(() => resolvePort(port));
    });
  });
}

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    Bun.spawnSync(["taskkill.exe", "/PID", String(pid), "/T", "/F"], {
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    return;
  }
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // 进程已退出。
  }
}

async function isDevServerAlive(port: number): Promise<boolean> {
  for (const host of ["[::1]", "127.0.0.1"]) {
    try {
      const res = await fetch(`http://${host}:${port}/__canvas-dev`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok && (await res.text()) === "infinite-canvas bun") {
        return true;
      }
    } catch {
      // 继续尝试下一个地址。
    }
  }
  return false;
}

async function ensureFrontendDevServer(port: number): Promise<(() => void) | null> {
  if (await isDevServerAlive(port)) return null;
  const child = Bun.spawn([process.execPath, FRONTEND_SCRIPT, "dev"], {
    cwd: ROOT,
    env: { ...process.env, CANVAS_DEV_PORT: String(port) },
    stdout: "ignore",
    stderr: "ignore",
    windowsHide: true,
  });
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) {
      throw new Error(`前端 dev server 提前退出（退出码 ${child.exitCode}）`);
    }
    if (await isDevServerAlive(port)) {
      return () => killProcessTree(child.pid);
    }
    await Bun.sleep(300);
  }
  killProcessTree(child.pid);
  throw new Error(`前端 dev server 在 ${port} 端口启动超时`);
}

async function waitForCdpReady(cdpPort: number, appChild: Bun.Subprocess): Promise<void> {
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    if (appChild.exitCode != null) {
      throw new Error(`Tauri 应用提前退出（退出码 ${appChild.exitCode}）`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json/version`, {
        signal: AbortSignal.timeout(1500),
      });
      if (res.ok) return;
    } catch {
      // 等待 WebView2 暴露调试端口。
    }
    await Bun.sleep(300);
  }
  throw new Error(`WebView2 CDP 端口 ${cdpPort} 在 35 秒内未就绪`);
}

async function waitForAppPage(browser: Browser): Promise<Page> {
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    for (const ctx of browser.contexts()) {
      for (const page of ctx.pages()) {
        const url = page.url();
        if (url && !url.startsWith("devtools://") && url !== "about:blank") {
          await page.waitForLoadState("domcontentloaded").catch(() => undefined);
          return page;
        }
      }
    }
    await Bun.sleep(250);
  }
  throw new Error("未能通过 CDP 获取到已加载的主窗口 WebView2 页面");
}

function killStaleDesktopProcesses(): void {
  if (process.platform !== "win32") return;
  // 按项目规则：启动测试前先清理残留的 tauri dev 监听进程、桌面端主进程树及其关联 WebView2 进程，
  // 避免锁住可执行文件或复用旧浏览器进程导致忽略 CDP 端口。
  Bun.spawnSync(
    [
      "powershell.exe",
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and ($_.Name -eq 'infinite-canvas.exe' -or ($_.Name -eq 'msedgewebview2.exe' -and $_.CommandLine -match 'infinite-canvas\\.exe') -or ($_.CommandLine -match 'tauri\\.js|tauri-cli')) } | ForEach-Object { taskkill.exe /PID $_.ProcessId /T /F 2>$null | Out-Null }`,
    ],
    { stdout: "ignore", stderr: "ignore", windowsHide: true },
  );
}

/** 启动隔离数据目录（--isolated-dev）下的真实 Tauri 桌面应用，并通过 Playwright CDP 直连 WebView2。 */
export async function launchDesktopApp(
  options?: DesktopE2EOptions,
): Promise<DesktopE2EContext> {
  killStaleDesktopProcesses();
  const executable = resolveTauriExecutable();
  const stopFrontend = await ensureFrontendDevServer(DEV_SERVER_PORT);
  const cdpPort = await allocateFreePort();
  const isolatedDataDir = mkdtempSync(join(tmpdir(), `infinite-canvas-e2e-${cdpPort}-`));
  const prevArgs = process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS?.trim();
  const webviewArgs = [prevArgs, `--remote-debugging-port=${cdpPort}`]
    .filter(Boolean)
    .join(" ");

  const appChild = Bun.spawn([executable, "--isolated-dev"], {
    cwd: ROOT,
    env: {
      ...process.env,
      ...options?.env,
      INFINITE_CANVAS_E2E_DATA_DIR: isolatedDataDir,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: webviewArgs,
    },
    stdout: "ignore",
    stderr: "ignore",
  });

  const cleanup = async () => {
    killProcessTree(appChild.pid);
    stopFrontend?.();
    // Windows 进程树退出后文件锁释放存在短暂延迟，重试后仍被占用时忽略以免掩盖真实断言结果。
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        rmSync(isolatedDataDir, { recursive: true, force: true });
        return;
      } catch {
        await Bun.sleep(200);
      }
    }
  };

  let browser: Browser | null = null;
  try {
    await waitForCdpReady(cdpPort, appChild);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
    const page = await waitForAppPage(browser);
    return {
      browser,
      page,
      cdpPort,
      isolatedDataDir,
      async close() {
        await browser?.close().catch(() => undefined);
        await cleanup();
      },
    };
  } catch (error) {
    await browser?.close().catch(() => undefined);
    await cleanup();
    throw error;
  }
}

export async function withDesktopApp(
  run: (ctx: DesktopE2EContext) => Promise<void>,
  options?: DesktopE2EOptions,
): Promise<void> {
  const ctx = await launchDesktopApp(options);
  try {
    await run(ctx);
  } finally {
    await ctx.close();
  }
}
