import { describe, expect, test } from "bun:test";
import { withDesktopApp } from "./fixture";

async function openComputerUseSettings(page: import("playwright-core").Page): Promise<void> {
  // 若首屏落在桌面首页，先新建一块画布进入画布工作台。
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
  await page.locator('#global-settings-dialog button[aria-label="操作电脑"]').click();
  await page.locator(".cu-panel").waitFor({ state: "visible", timeout: 10_000 });
}

describe("Windows 桌面端到端测试（Playwright CDP 直连 WebView2）：操作电脑", () => {
  test(
    "应用内 UI 全链路：1:1 对齐呈现、开关持久化、浏览器网站配置与后端真实拦截",
    async () => {
      await withDesktopApp(async ({ page }) => {
        await openComputerUseSettings(page);

        // 1. 验证 1:1 对齐 LibTV 的标题、副标题、控制卡片与空态文案
        await expect(page.locator("#provider-settings-title").textContent()).resolves.toBe("操作电脑");
        await expect(page.locator(".settings-dialog__subtitle").textContent()).resolves.toContain(
          "让 Agent 在你的电脑上看屏幕、点鼠标、敲键盘，并使用你的 Chrome",
        );
        await expect(page.locator(".cu-panel").textContent()).resolves.toContain("任意应用");
        await expect(page.locator(".cu-panel").textContent()).resolves.toContain(
          "开启后所有对话都可操作任意应用，不再逐个应用确认",
        );
        await expect(page.locator(".cu-panel").textContent()).resolves.toContain("浏览器");
        await expect(page.locator(".cu-panel").textContent()).resolves.toContain(
          "管理 Agent 使用浏览器的权限与网站配置",
        );
        await expect(page.locator(".cu-panel").textContent()).resolves.toContain("已授权的应用");
        await expect(page.locator(".cu-empty").textContent()).resolves.toBe("暂无单独授权的应用");

        const anyAppSwitch = page.locator('button[aria-label="允许所有对话操作任意应用"]');
        const browserSwitch = page.locator('button[aria-label="允许 Agent 使用你的 Chrome"]');

        // 确保基线状态（防止上次测试残留）
        if ((await anyAppSwitch.getAttribute("aria-checked")) === "true") {
          await anyAppSwitch.click();
          await page.waitForFunction(
            () =>
              document
                .querySelector('button[aria-label="允许所有对话操作任意应用"]')
                ?.getAttribute("aria-checked") === "false",
          );
        }
        if ((await browserSwitch.getAttribute("aria-checked")) === "false") {
          await browserSwitch.click();
          await page.waitForFunction(
            () =>
              document
                .querySelector('button[aria-label="允许 Agent 使用你的 Chrome"]')
                ?.getAttribute("aria-checked") === "true",
          );
        }

        // 2. 开启「任意应用」，验证实时文案联动与关闭弹窗重开后仍从 Rust 后端恢复
        await anyAppSwitch.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('button[aria-label="允许所有对话操作任意应用"]')
              ?.getAttribute("aria-checked") === "true",
        );
        await expect(page.locator(".cu-group-title__meta").textContent()).resolves.toBe(
          "「任意应用」开启时不逐个检查",
        );

        await page.locator('button[aria-label="关闭设置"]').click();
        await page.locator("#global-settings-dialog").waitFor({ state: "hidden", timeout: 5_000 });
        await openComputerUseSettings(page);
        expect(await anyAppSwitch.getAttribute("aria-checked")).toBe("true");

        // 恢复关闭「任意应用」
        await anyAppSwitch.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('button[aria-label="允许所有对话操作任意应用"]')
              ?.getAttribute("aria-checked") === "false",
        );

        // 3. 点击「管理」进入「浏览器权限」子视图，验证 100% 对齐 LibTV 的顶栏、三区块与真实持久化
        await page.locator(".cu-manage-btn", { hasText: "管理" }).click();
        await page.locator(".cu-browser-panel").waitFor({ state: "visible", timeout: 5_000 });
        await expect(page.locator("#provider-settings-title").textContent()).resolves.toBe("浏览器权限");
        await expect(page.locator(".settings-dialog__subtitle").count()).resolves.toBe(0);
        await expect(page.locator(".cu-browser-panel").textContent()).resolves.toContain("网页访问权限");
        await expect(page.locator(".cu-browser-panel").textContent()).resolves.toContain("允许所有网站访问");
        await expect(page.locator(".cu-browser-panel").textContent()).resolves.toContain("外部浏览器");
        await expect(page.locator(".cu-browser-panel").textContent()).resolves.toContain("Google Chrome");
        await expect(page.locator(".cu-browser-panel").textContent()).resolves.toContain("已获准访问的网站");
        await expect(page.locator(".cu-browser-sites-empty").textContent()).resolves.toContain(
          "尚未授权任何网站",
        );

        // 3a. 切换「允许所有网站访问」开关，验证关闭弹窗重开后从 Rust 后端真实恢复
        const allowAllSwitch = page.locator('button[aria-label="允许所有网站访问"]');
        expect(await allowAllSwitch.getAttribute("aria-checked")).toBe("false");
        await allowAllSwitch.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('button[aria-label="允许所有网站访问"]')
              ?.getAttribute("aria-checked") === "true",
        );

        await page.locator('button[aria-label="关闭设置"]').click();
        await page.locator("#global-settings-dialog").waitFor({ state: "hidden", timeout: 5_000 });
        await openComputerUseSettings(page);
        await page.locator(".cu-manage-btn", { hasText: "管理" }).click();
        await page.locator(".cu-browser-panel").waitFor({ state: "visible", timeout: 5_000 });
        expect(await allowAllSwitch.getAttribute("aria-checked")).toBe("true");

        // 恢复关闭「允许所有网站访问」
        await allowAllSwitch.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('button[aria-label="允许所有网站访问"]')
              ?.getAttribute("aria-checked") === "false",
        );

        // 3b. 点击「连接」验证弹出对齐 LibTV 的 Google Chrome 两步连接向导
        await page.locator(".cu-browser-connect", { hasText: "连接" }).click();
        await page.locator(".cu-chrome-connect").waitFor({ state: "visible", timeout: 5_000 });
        await expect(page.locator(".cu-chrome-connect").textContent()).resolves.toContain("连接 Google Chrome");
        await expect(page.locator(".cu-chrome-connect").textContent()).resolves.toContain("添加 LibTV 扩展");
        await expect(page.locator(".cu-chrome-connect").textContent()).resolves.toContain("自动连接");
        await page.locator('button[aria-label="关闭 Chrome 连接向导"]').click();
        await page.locator(".cu-chrome-connect").waitFor({ state: "hidden", timeout: 5_000 });

        // 3c. 通过真实 Tauri IPC 写入一条已获准网站，验证列表展示与确认删除全链路
        await page.evaluate(async () => {
          const internals = (
            window as unknown as {
              __TAURI_INTERNALS__?: {
                invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
              };
            }
          ).__TAURI_INTERNALS__;
          await internals?.invoke("save_general_settings", {
            patch: { computerBrowserAllowedSites: ["github.com"] },
          });
        });
        await page.locator('button[aria-label="关闭设置"]').click();
        await page.locator("#global-settings-dialog").waitFor({ state: "hidden", timeout: 5_000 });
        await openComputerUseSettings(page);
        await page.locator(".cu-manage-btn", { hasText: "管理" }).click();
        await page
          .locator(".cu-browser-site-host", { hasText: "github.com" })
          .waitFor({ state: "visible", timeout: 5_000 });
        await page.locator('button[aria-label="撤销对 github.com 的授权"]').click();
        await page.locator(".cu-confirm-dialog").waitFor({ state: "visible", timeout: 5_000 });
        await expect(page.locator(".cu-confirm-dialog").textContent()).resolves.toContain(
          "删除已授权的网站",
        );
        await page.locator(".cu-confirm-danger", { hasText: "删除" }).click();
        await page.locator(".cu-browser-sites-empty").waitFor({ state: "visible", timeout: 5_000 });

        // 返回主视图
        await page.locator('button[aria-label="返回操作电脑"]').click();
        await browserSwitch.waitFor({ state: "visible", timeout: 5_000 });

        // 4. 关闭「浏览器」开关：验证「浏览器权限」页弹出未启用提醒卡、外部浏览器置灰，且真实 Tauri 后端拦截联网检索
        await browserSwitch.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('button[aria-label="允许 Agent 使用你的 Chrome"]')
              ?.getAttribute("aria-checked") === "false",
        );

        await page.locator(".cu-manage-btn", { hasText: "管理" }).click();
        await page.locator(".cu-notice-card").waitFor({ state: "visible", timeout: 5_000 });
        await expect(page.locator(".cu-notice-card").textContent()).resolves.toContain(
          "Chrome 未启用",
        );
        expect(await page.locator(".cu-browser-dependents").getAttribute("data-disabled")).toBe(
          "true",
        );

        // 通过应用自身 Tauri IPC 验证后端真实拦截 desktop_agent_search_images
        const blockedError = await page.evaluate(async () => {
          const internals = (
            window as unknown as {
              __TAURI_INTERNALS__?: {
                invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
              };
            }
          ).__TAURI_INTERNALS__;
          if (!internals) return "MISSING_TAURI_INTERNALS";
          try {
            await internals.invoke("desktop_agent_search_images", {
              query: "cinema",
              count: 1,
            });
            return "UNEXPECTED_SUCCESS";
          } catch (error) {
            return typeof error === "string" ? error : JSON.stringify(error);
          }
        });
        expect(blockedError).toContain("关闭「浏览器」权限");

        // 点击提示条按钮返回「操作电脑」并恢复「浏览器」开关为默认开启
        await page.locator(".cu-notice-btn").click();
        await browserSwitch.waitFor({ state: "visible", timeout: 5_000 });
        await browserSwitch.click();
        await page.waitForFunction(
          () =>
            document
              .querySelector('button[aria-label="允许 Agent 使用你的 Chrome"]')
              ?.getAttribute("aria-checked") === "true",
        );
      });
    },
    90_000,
  );
});
