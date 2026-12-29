import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { withDesktopApp } from "./fixture";

function sha256IfExists(path: string): string | null {
  if (!existsSync(path)) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

async function openModelSettings(page: import("playwright-core").Page): Promise<void> {
  const createCanvasCard = page.locator('button[data-desktop-entry-card="create_new"]');
  const settingsRailBtn = page.locator(
    'button[data-canvas-tool="settings"], button[aria-label="打开全局设置"]',
  );

  await Promise.race([
    createCanvasCard.waitFor({ state: "visible", timeout: 20_000 }).catch(() => undefined),
    settingsRailBtn.first().waitFor({ state: "visible", timeout: 20_000 }).catch(() => undefined),
  ]);

  if ((await settingsRailBtn.count()) === 0 && (await createCanvasCard.isVisible())) {
    await createCanvasCard.click();
    await settingsRailBtn.first().waitFor({ state: "visible", timeout: 20_000 });
  }

  await settingsRailBtn.first().click();
  await page.locator("#global-settings-dialog").waitFor({ state: "visible", timeout: 10_000 });
  await page.locator('#global-settings-dialog button[aria-label="模型管理"]').click();
  await page.locator(".canvas-mcp-settings").waitFor({ state: "visible", timeout: 10_000 });
}

describe("Windows 桌面端到端测试（Playwright CDP 直连 WebView2）：Codex 桌面端插件接入", () => {
  test(
    "应用内 UI 全链路：仅保留桌面端插件入口、隔离安装与幂等更新、本地 MCP 协议可用",
    async () => {
      const realCodexConfig = join(homedir(), ".codex", "config.toml");
      const realConfigHashBefore = sha256IfExists(realCodexConfig);

      // 放在 LocalAppData 下避免 Codex 对系统 Temp 目录发出 alias 警告。
      const baseDir =
        process.platform === "win32"
          ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
          : homedir();
      const isolatedCodexHome = join(baseDir, `infinite-canvas-e2e-codex-${Date.now()}`);
      mkdirSync(isolatedCodexHome, { recursive: true });

      try {
        await withDesktopApp(
          async ({ page, isolatedDataDir }) => {
            await openModelSettings(page);

            const card = page.locator(".canvas-mcp-settings");
            await card.scrollIntoViewIfNeeded();

            // 1. UI 契约：仅保留 Codex 桌面端插件入口，无 CLI 命令、无手动 MCP 地址或令牌泄漏。
            await expect(card.locator(".settings-step").textContent()).resolves.toBe("04");
            await expect(card.locator("#canvas-mcp-settings-title").textContent()).resolves.toBe(
              "Codex 接入",
            );
            await page.waitForFunction(
              () =>
                document
                  .querySelector(".canvas-mcp-settings .tos-status-badge")
                  ?.textContent?.includes("MCP 已启动") === true,
              { timeout: 10_000 },
            );

            const cardText = (await card.textContent()) ?? "";
            expect(cardText).toContain("安装或更新 Codex 插件");
            expect(cardText).toContain("Codex 桌面端");
            expect(cardText).not.toContain("Codex CLI");
            expect(cardText).not.toContain("手动接入 MCP");
            expect(cardText).not.toContain("codex mcp add");
            expect(cardText).not.toContain("复制地址");
            expect(cardText).not.toContain("复制命令");
            expect(cardText).not.toContain("127.0.0.1:47823/mcp/");
            expect(await card.locator(".canvas-mcp-settings__manual").count()).toBe(0);

            // 确认「模型管理」已无「应用升级」区块。
            expect(await page.locator(".app-update-settings").count()).toBe(0);

            // 2. 真实 UI 点击触发 install_canvas_codex_plugin -> Codex 桌面端 codex.exe 全链路安装。
            const installBtn = card.locator("button.canvas-mcp-settings__copy", {
              hasText: "安装或更新 Codex 插件",
            });
            await installBtn.click();

            await page.waitForFunction(
              () => {
                const status = document.querySelector(".canvas-mcp-settings__hint")?.textContent ?? "";
                const error = document.querySelector(".canvas-mcp-settings__error")?.textContent ?? "";
                return status.includes("已安装并启用「无限画布」") || error.length > 0;
              },
              { timeout: 45_000 },
            );
            expect(await card.locator(".canvas-mcp-settings__error").count()).toBe(0);
            expect((await card.locator(".canvas-mcp-settings__hint").textContent()) ?? "").toContain(
              "已安装并启用「无限画布」",
            );

            // 3. 核对隔离 CODEX_HOME 配置与隔离数据目录产物。
            const isolatedConfigPath = join(isolatedCodexHome, "config.toml");
            expect(existsSync(isolatedConfigPath)).toBe(true);
            const isolatedConfig = readFileSync(isolatedConfigPath, "utf8");
            expect(isolatedConfig).toContain("infinite-canvas-local");
            expect(isolatedConfig).toContain("infinite-canvas@infinite-canvas-local");
            expect(isolatedConfig).toContain("enabled = true");

            const token = readFileSync(join(isolatedDataDir, "canvas-mcp-token"), "utf8").trim();
            expect(token.length).toBeGreaterThanOrEqual(32);
            const mcpJsonPath = join(
              isolatedDataDir,
              "codex-marketplace",
              "plugins",
              "infinite-canvas",
              "mcp.json",
            );
            const mcpConfig = JSON.parse(readFileSync(mcpJsonPath, "utf8")) as {
              mcpServers: { "infinite-canvas": { type: string; url: string } };
            };
            const mcpUrl = mcpConfig.mcpServers["infinite-canvas"].url;
            expect(mcpConfig.mcpServers["infinite-canvas"].type).toBe("streamable-http");
            expect(mcpUrl).toBe(`http://127.0.0.1:47823/mcp/${token}`);

            // 4. 直连运行中的本地 MCP 服务验证协议与鉴权。
            const wrongRes = await fetch("http://127.0.0.1:47823/mcp/invalid-token", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            });
            expect(wrongRes.status).toBe(404);

            const initRes = await fetch(mcpUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-03-26",
                  capabilities: {},
                  clientInfo: { name: "e2e", version: "1.0" },
                },
              }),
            });
            expect(initRes.status).toBe(200);
            const initBody = (await initRes.json()) as {
              result: { protocolVersion: string; serverInfo: { name: string } };
            };
            expect(initBody.result.protocolVersion).toBe("2025-03-26");
            expect(initBody.result.serverInfo.name).toBe("infinite-canvas");

            const notifRes = await fetch(mcpUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
            });
            expect(notifRes.status).toBe(202);

            const toolsRes = await fetch(mcpUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
            });
            expect(toolsRes.status).toBe(200);
            const toolsBody = (await toolsRes.json()) as { result: { tools: { name: string }[] } };
            expect(toolsBody.result.tools.length).toBeGreaterThanOrEqual(20);
            expect(toolsBody.result.tools.some((t) => t.name === "canvas_list")).toBe(true);

            const listRes = await fetch(mcpUrl, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: { name: "canvas_list", arguments: {} },
              }),
            });
            expect(listRes.status).toBe(200);
            const listBody = (await listRes.json()) as { result: { isError: boolean } };
            expect(listBody.result.isError).toBe(false);

            // 5. 重复点击「安装或更新 Codex 插件」验证更新路径幂等可用。
            // React 在异步 IPC 开始时同步清除已安装文案，先等到状态重置再等二次安装完成。
            const secondResetPromise = page.waitForFunction(
              () => {
                const status = document.querySelector(".canvas-mcp-settings__hint")?.textContent ?? "";
                return !status.includes("已安装并启用「无限画布」");
              },
              { timeout: 10_000 },
            );
            await installBtn.click();
            await secondResetPromise;
            await page.waitForFunction(
              () => {
                const status = document.querySelector(".canvas-mcp-settings__hint")?.textContent ?? "";
                const error = document.querySelector(".canvas-mcp-settings__error")?.textContent ?? "";
                return status.includes("已安装并启用「无限画布」") || error.length > 0;
              },
              { timeout: 45_000 },
            );
            expect(await card.locator(".canvas-mcp-settings__error").count()).toBe(0);
            expect(readFileSync(isolatedConfigPath, "utf8")).toContain("enabled = true");
          },
          { env: { CODEX_HOME: isolatedCodexHome } },
        );
      } finally {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          try {
            rmSync(isolatedCodexHome, { recursive: true, force: true });
            break;
          } catch {
            await Bun.sleep(200);
          }
        }
      }

      // 确保未修改用户真实的 ~/.codex/config.toml。
      expect(sha256IfExists(realCodexConfig)).toBe(realConfigHashBefore);
    },
    120_000,
  );
});
