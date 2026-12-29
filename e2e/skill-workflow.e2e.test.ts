import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { unzipSync } from "fflate";
import { launchDesktopApp, type DesktopE2EContext } from "./fixture";

type InvokeFn = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

describe("Windows 桌面端到端测试（Playwright CDP 直连 WebView2）：技能全链路最优闭环", () => {
  let ctx: DesktopE2EContext;
  let tempRoot: string;
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];

  beforeAll(async () => {
    tempRoot = mkdtempSync(join(tmpdir(), "skill-e2e-suite-"));
    ctx = await launchDesktopApp();
    ctx.page.on("pageerror", (error) => {
      pageErrors.push(error.message || String(error));
    });
    ctx.page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        // 忽略隔离空库未配置外部服务或首次探测默认画布 canvas-scene-03 的既有非技能噪声
        if (!/favicon|font|net::ERR_CONNECTION_REFUSED|127\.0\.0\.1:8188|get_canvas_document.*canvas-scene-03.*not_found/i.test(text)) {
          consoleErrors.push(text);
        }
      }
    });
    await ctx.page.locator('button:has-text("插件扩展")').first().waitFor({ state: "visible", timeout: 25_000 });
  }, 60_000);

  afterAll(async () => {
    await ctx?.close();
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
  }, 30_000);

  const openPluginsTab = async () => {
    await ctx.page.locator('button:has-text("插件扩展")').first().click();
    await ctx.page.locator(".home-plugins__skills").waitFor({ state: "visible", timeout: 10_000 });
  };

  test(
    "1. 技能广场：多案例轮播、frontmatter 剥离、收藏去重、添加与去使用",
    async () => {
      const { page } = ctx;
      await openPluginsTab();
      await page.locator(".home-plugins__skill-card:not(.home-plugins__skill-card--skeleton)").first().waitFor({ state: "visible", timeout: 15_000 });

      expect(await page.locator(".home-plugins__skill-state[role='alert']").count()).toBe(0);
      const categoriesText = (await page.locator(".home-plugins__skill-categories").textContent()) ?? "";
      for (const label of ["推荐", "专业影视", "音乐MV", "发现"]) {
        expect(categoriesText).toContain(label);
      }

      // 搜索并打开自带 4 张图片案例的真实技能验证多案例轮播
      const multiName = "电影质感画面专业生成";
      await page.locator('.home-plugins__skill-search input[aria-label="搜索技能"]').fill(multiName);
      const multiCard = page.locator(".home-plugins__skill-card:not(.home-plugins__skill-card--skeleton)", { hasText: multiName }).first();
      await multiCard.waitFor({ state: "visible", timeout: 10_000 });
      await multiCard.locator(".home-plugins__skill-cover-btn").click();
      await page.locator(".home-skill-detail").waitFor({ state: "visible", timeout: 10_000 });
      expect(((await page.locator(".home-skill-detail__heading h2").textContent()) ?? "").trim()).toBe(multiName);

      const nav = page.locator(".home-skill-detail__example-nav");
      await nav.waitFor({ state: "visible", timeout: 5_000 });
      expect((await nav.textContent()) ?? "").toContain("1 / 4");
      await nav.locator('button[aria-label="下一个案例"]').click();
      expect((await nav.textContent()) ?? "").toContain("2 / 4");
      await nav.locator('button[aria-label="上一个案例"]').click();
      expect((await nav.textContent()) ?? "").toContain("1 / 4");

      // 源码视图保留 frontmatter，预览视图剥离 YAML frontmatter
      await page.locator('.home-skill-detail button[aria-label="查看源码"]').click();
      await page.locator(".home-skill-detail__source").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('.home-skill-detail button[aria-label="预览 Markdown"]').click();
      await page.locator(".home-skill-detail__markdown").waitFor({ state: "visible", timeout: 5_000 });
      const previewH2s = await page.locator(".home-skill-detail__markdown h2").allTextContents();
      expect(previewH2s.some((t) => /^name:/i.test(t.trim()))).toBe(false);

      // 收藏 + 添加 -> 主按钮变为「去使用」-> 跳转首页插入技能标签
      const detailFavBtn = page.locator('.home-skill-detail__actions .home-skill-detail__icon[aria-pressed]').first();
      await detailFavBtn.click();
      await page.waitForFunction(
        () => document.querySelector(".home-skill-detail__actions .home-skill-detail__icon[aria-pressed]")?.getAttribute("aria-pressed") === "true",
        { timeout: 10_000 },
      );

      const addBtn = page.locator(".home-skill-detail__add");
      await addBtn.click();
      await page.waitForFunction(
        () => document.querySelector(".home-skill-detail__add")?.textContent?.trim() === "去使用",
        { timeout: 15_000 },
      );
      await addBtn.click();
      await page.locator(".desktop-home-tag--skill").waitFor({ state: "visible", timeout: 10_000 });
      expect((await page.locator(".desktop-home-tag--skill").textContent()) ?? "").toContain(multiName);

      // 切回「收藏」确认无重复卡片（恰好 1 张）
      await openPluginsTab();
      await page.locator('.home-plugins__skill-tabs button:has-text("收藏")').click();
      await page.locator(".home-plugins__skill-card:not(.home-plugins__skill-card--skeleton)").first().waitFor({ state: "visible", timeout: 10_000 });
      expect(await page.locator(".home-plugins__skill-card", { hasText: multiName }).count()).toBe(1);
    },
    60_000,
  );

  test(
    "2. 我的管理闭环：创建、启停、双层弹窗 Escape 仲裁、刷新持久化与删除",
    async () => {
      const { page } = ctx;
      await openPluginsTab();
      await page.locator('.home-plugins__skill-tabs button:has-text("我的")').click();
      await page.locator(".home-plugins__skill-mine-actions").waitFor({ state: "visible", timeout: 5_000 });

      // 创建新技能
      await page.locator('.home-plugins__skill-create-wrap button:has-text("新建技能")').click();
      await page.locator('.home-plugins__skill-menu button[role="menuitem"]:has-text("手动创建技能")').click();
      await page.locator(".home-skill-editor").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('.home-skill-editor input[required]').fill("E2E-自定义技能");
      await page.locator(".home-skill-editor textarea").first().fill("用于桌面端全链路验证的技能");
      await page.locator('.home-skill-editor textarea[aria-label="技能内容"]').fill("# 步骤\n\n输出清晰分镜脚本。");
      await page.locator('.home-skill-editor button[aria-label="预览 Markdown"]').click();
      await page.locator(".home-skill-editor__preview").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('.home-skill-editor button:has-text("创建")').click();
      await page.locator(".home-skill-editor").waitFor({ state: "hidden", timeout: 8_000 });

      // 搜索、停用、启用
      await page.locator('.home-plugins__skill-search input[aria-label="搜索我的技能"]').fill("E2E-自定义技能");
      const customCard = page.locator('.home-plugins__skill-card--local:has-text("E2E-自定义技能")');
      await customCard.waitFor({ state: "visible", timeout: 5_000 });

      await customCard.locator('button[aria-label^="更多操作"]').click();
      await customCard.getByRole("menuitem", { name: "停用", exact: true }).click();
      await customCard.locator('.home-plugins__skill-badge--muted:has-text("已停用")').waitFor({ state: "visible", timeout: 5_000 });
      expect(await customCard.locator('.home-plugins__skill-add:has-text("去使用")').isDisabled()).toBe(true);

      await customCard.locator('button[aria-label^="更多操作"]').click();
      await customCard.getByRole("menuitem", { name: "启用", exact: true }).click();
      await customCard.locator(".home-plugins__skill-badge--muted").waitFor({ state: "hidden", timeout: 5_000 });

      // 双层弹窗 Escape 仲裁：详情 -> 编辑 -> 按一次 Esc 只关编辑，保留详情
      await customCard.locator(".home-plugins__skill-local-btn").click();
      await page.locator(".home-skill-detail").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator(".home-skill-detail").getByRole("button", { name: "编辑", exact: true }).click();
      await page.locator(".home-skill-editor").waitFor({ state: "visible", timeout: 5_000 });
      await page.keyboard.press("Escape");
      await page.locator(".home-skill-editor").waitFor({ state: "hidden", timeout: 5_000 });
      expect(await page.locator(".home-skill-detail").isVisible()).toBe(true);
      await page.keyboard.press("Escape");
      await page.locator(".home-skill-detail").waitFor({ state: "hidden", timeout: 5_000 });

      // 编辑更新描述 -> 真实刷新页面验证持久化落盘
      await customCard.locator('button[aria-label^="更多操作"]').click();
      await customCard.getByRole("menuitem", { name: "编辑", exact: true }).click();
      await page.locator(".home-skill-editor").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator(".home-skill-editor textarea").first().fill("已持久化更新描述");
      await page.locator(".home-skill-editor").getByRole("button", { name: "保存", exact: true }).click();
      await page.locator(".home-skill-editor").waitFor({ state: "hidden", timeout: 5_000 });

      await page.reload({ waitUntil: "domcontentloaded" });
      await openPluginsTab();
      await page.locator('.home-plugins__skill-tabs button:has-text("我的")').click();
      await page.locator('.home-plugins__skill-search input[aria-label="搜索我的技能"]').fill("E2E-自定义技能");
      const persistedCard = page.locator('.home-plugins__skill-card--local:has-text("E2E-自定义技能")');
      await persistedCard.waitFor({ state: "visible", timeout: 10_000 });
      expect((await persistedCard.textContent()) ?? "").toContain("已持久化更新描述");

      // 删除并验证刷新后仍已移除
      await persistedCard.locator('button[aria-label^="更多操作"]').click();
      await persistedCard.getByRole("menuitem", { name: "删除", exact: true }).click();
      await page.locator(".home-skill-confirm").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('.home-skill-confirm button:has-text("确认删除")').click();
      await page.locator(".home-skill-confirm").waitFor({ state: "hidden", timeout: 5_000 });
      expect(await persistedCard.count()).toBe(0);
    },
    60_000,
  );

  test(
    "3. 多文件技能包：UI 详情下拉读取附属文件、IPC 安全边界、ZIP 导出与删除磁盘清理",
    async () => {
      const { page } = ctx;
      const sampleDir = join(tempRoot, "demo-e2e-skill");
      const refsDir = join(sampleDir, "references");
      const exportZipPath = join(tempRoot, "exported-e2e-skill.zip");
      mkdirSync(refsDir, { recursive: true });
      writeFileSync(
        join(sampleDir, "SKILL.md"),
        "---\nname: E2E-多文件包\ndescription: 验证 UI 下拉切换附属文件与删除清理磁盘\n---\n\n# 主规则\n\n请参考 references/guide.md。\n",
        "utf8",
      );
      writeFileSync(join(refsDir, "guide.md"), "# 附属指南\n\n保持分镜节奏稳定。\n", "utf8");
      writeFileSync(join(sampleDir, ".DS_Store"), "ignore-me", "utf8");

      const ipc = await page.evaluate(
        async ({ dirPath, zipTarget }) => {
          const internals = (window as unknown as { __TAURI_INTERNALS__?: { invoke: InvokeFn } }).__TAURI_INTERNALS__;
          if (!internals?.invoke) throw new Error("缺少 Tauri invoke 桥");
          const imported = await internals.invoke<{ packageId: string; fileName: string; definition: string }>(
            "import_create_skill_directory",
            { path: dirPath },
          );
          const contents = await internals.invoke<{ root: string; files: Array<{ path: string; size: number }> }>(
            "read_create_skill_package",
            { packageId: imported.packageId },
          );
          const refText = await internals.invoke<string>("read_create_skill_package_file", {
            packageId: imported.packageId,
            path: "references/guide.md",
          });
          let traversalBlocked = false;
          try {
            await internals.invoke<string>("read_create_skill_package_file", {
              packageId: imported.packageId,
              path: "../manifest.json",
            });
          } catch {
            traversalBlocked = true;
          }
          await internals.invoke("export_create_skill_package", {
            packageId: imported.packageId,
            name: "E2E-导出测试",
            description: "更新后的导出描述",
            instructions: "# 导出规则\n\n这是更新后的 SKILL.md。",
            targetPath: zipTarget,
          });
          return { imported, contents, refText, traversalBlocked };
        },
        { dirPath: sampleDir, zipTarget: exportZipPath },
      );

      expect(ipc.imported.fileName).toBe("demo-e2e-skill");
      expect(ipc.contents.files.map((f) => f.path).sort()).toEqual(["SKILL.md", "references/guide.md"]);
      expect(ipc.refText).toContain("保持分镜节奏稳定");
      expect(ipc.traversalBlocked).toBe(true);
      const zipEntries = unzipSync(new Uint8Array(readFileSync(exportZipPath)));
      const dec = new TextDecoder("utf-8");
      expect(dec.decode(zipEntries["SKILL.md"]!)).toContain("这是更新后的 SKILL.md");
      expect(dec.decode(zipEntries["references/guide.md"]!)).toContain("保持分镜节奏稳定");

      // 注册到隔离 appDataDir 的 create-library-preferences.json 并 reload，走真实 UI 多文件切换与删除清理
      const packageDir = dirname(ipc.contents.root);
      const appDataRoot = dirname(dirname(packageDir));
      expect(existsSync(packageDir)).toBe(true);
      const prefsPath = join(appDataRoot, "create-library-preferences.json");
      const currentPrefs = existsSync(prefsPath)
        ? (JSON.parse(readFileSync(prefsPath, "utf8")) as { agentSkills?: unknown[]; [k: string]: unknown })
        : {};
      const skillEntry = {
        id: "e2e-multi-file-skill-0001",
        packageId: ipc.imported.packageId,
        name: "E2E-多文件包",
        description: "验证 UI 下拉切换附属文件与删除清理磁盘",
        instructions: "# 主规则\n\n请参考 references/guide.md。",
        enabled: true,
      };
      writeFileSync(
        prefsPath,
        JSON.stringify({
          ...currentPrefs,
          agentSkills: [...(Array.isArray(currentPrefs.agentSkills) ? currentPrefs.agentSkills : []), skillEntry],
        }),
        "utf8",
      );

      await page.reload({ waitUntil: "domcontentloaded" });
      await openPluginsTab();
      await page.locator('.home-plugins__skill-tabs button:has-text("我的")').click();
      await page.locator('.home-plugins__skill-search input[aria-label="搜索我的技能"]').fill("E2E-多文件包");
      const pkgCard = page.locator('.home-plugins__skill-card--local:has-text("E2E-多文件包")');
      await pkgCard.waitFor({ state: "visible", timeout: 10_000 });
      await pkgCard.locator(".home-plugins__skill-local-btn").click();
      await page.locator(".home-skill-detail").waitFor({ state: "visible", timeout: 5_000 });
      expect((await page.locator(".home-skill-detail__file-count").textContent()) ?? "").toContain("2 个文件");

      // 在真实详情弹窗中打开文件下拉切换到 references/guide.md
      await page.locator(".home-skill-detail__file-select").click();
      await page.locator(".home-skill-detail__file-menu").getByText("references/guide.md").click();
      await page.waitForFunction(
        () => (document.querySelector(".home-skill-detail__markdown")?.textContent ?? "").includes("保持分镜节奏稳定"),
        { timeout: 10_000 },
      );

      // 点击详情页「删除技能」-> 确认删除 -> 断言磁盘包目录已移除
      await page.locator('.home-skill-detail button[aria-label="删除技能"]').click();
      await page.locator(".home-skill-confirm").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('.home-skill-confirm button:has-text("确认删除")').click();
      await page.locator(".home-skill-confirm").waitFor({ state: "hidden", timeout: 5_000 });
      await page.waitForFunction(() => !document.querySelector(".home-skill-detail"), { timeout: 5_000 });
      // 等待后台 discard_create_skill_import 完成
      let removed = false;
      for (let i = 0; i < 20; i += 1) {
        if (!existsSync(packageDir)) {
          removed = true;
          break;
        }
        await Bun.sleep(150);
      }
      expect(removed).toBe(true);
    },
    60_000,
  );

  test(
    "4. 首页就地导入、斜杠技能助手、TV Director 草稿卡保存闭环与零未捕获异常守卫",
    async () => {
      const { page } = ctx;
      await page.locator('button:has-text("首页"), button[aria-label="首页"]').first().click();
      await page.locator(".desktop-home__composer-add").waitFor({ state: "visible", timeout: 10_000 });

      // `+ -> 技能` 就地导入弹窗 3 tab
      await page.locator(".desktop-home__composer-add").click();
      await page.locator('[role="menuitem"]:has-text("技能")').click();
      await page.locator(".desktop-home-skill-modal").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('.desktop-home-skill-modal button:has-text("导入规则")').click();
      await page.locator(".home-skill-editor__import").waitFor({ state: "visible", timeout: 5_000 });
      const importTabs = (await page.locator(".home-skill-editor__import-tabs").textContent()) ?? "";
      expect(importTabs).toContain(".md / .zip 文件");
      expect(importTabs).toContain("技能文件夹");
      expect(importTabs).toContain("HTTPS 直链");
      await page.locator('.home-skill-editor button[aria-label="关闭弹窗"]').click();

      // `/` 置顶「技能助手」-> 新建画布并进入 TV Director 技能助手模式
      const editor = page.locator(".desktop-home-rich-editor");
      await editor.click();
      await page.keyboard.type("/");
      await page.locator(".desktop-home-slash-menu").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('.desktop-home-slash-menu__row:has-text("技能助手")').click();
      await page.locator('.tv-director__directing-mode:has-text("技能助手")').waitFor({ state: "visible", timeout: 20_000 });
      await page.locator(".tv-director__skill-intake").waitFor({ state: "visible", timeout: 5_000 });
      await page.locator('.tv-director__skill-intake button:has-text("从零聊出一个技能")').click();
      await page.waitForFunction(
        () => (document.querySelector(".tv-director__composer [contenteditable]")?.textContent ?? "").includes("从零创建一个新的创作技能"),
        { timeout: 5_000 },
      );

      // 预置一条含 plan.skillDraft 的历史轮次验证「已创建技能草稿」UI 卡片 -> 编辑并保存 -> 落盘核验（非真实付费 LLM）
      const injected = await page.evaluate(() => {
        const key = Object.keys(localStorage).find((k) => k.startsWith("canvas-tv-director:v1:") && !k.endsWith(":drafts"))
          ?? `canvas-tv-director:v1:${localStorage.getItem("infinite-canvas:active-canvas-id") ?? ""}`;
        const threadId = "e2e-skill-draft-thread";
        const history = {
          active: threadId,
          threads: [
            {
              id: threadId,
              title: "技能助手 E2E",
              turns: [
                {
                  id: "e2e-turn-1",
                  input: "帮我生成一个测试技能草稿",
                  attachments: [],
                  sources: {},
                  status: "complete",
                  skillCreation: true,
                  plan: {
                    reply: "已为你生成技能草稿。",
                    nodes: [],
                    links: [],
                    skillDraft: {
                      name: "E2E-草稿技能",
                      description: "来自预置草稿卡片测试",
                      instructions: "# 规则\n\n保持画面统一。",
                    },
                  },
                },
              ],
            },
          ],
        };
        if (key.endsWith(":")) return false;
        localStorage.setItem(key, JSON.stringify(history));
        return true;
      });
      expect(injected).toBe(true);

      // 重载后先从首页「最近项目」重进「技能助手」画布，再打开创作 Agent（TV Director）
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.locator('[data-desktop-recent-projects]').waitFor({ state: "visible", timeout: 15_000 }).catch(() => undefined);
      const recentCard = page.locator('[data-desktop-recent-projects] button:has-text("技能助手")').first();
      if (await recentCard.isVisible().catch(() => false)) {
        await recentCard.click();
      }
      const openAgentBtn = page.locator('button[aria-label="打开创作Agent"]').first();
      await openAgentBtn.waitFor({ state: "visible", timeout: 20_000 });
      await openAgentBtn.click();
      await page.locator('.tv-director__plan:has-text("已创建技能草稿")').waitFor({ state: "visible", timeout: 10_000 });
      await page.locator('.tv-director__skill-draft-actions button:has-text("添加到对话使用")').click();
      await page.locator('.tv-director__skill-chip:has-text("E2E-草稿技能")').waitFor({ state: "visible", timeout: 10_000 });

      // 真实重载回首页，确认草稿技能已持久化至磁盘并在「我的」中恢复
      await page.reload({ waitUntil: "domcontentloaded" });
      await openPluginsTab();
      await page.locator('.home-plugins__skill-tabs button:has-text("我的")').click();
      await page.locator('.home-plugins__skill-search input[aria-label="搜索我的技能"]').fill("E2E-草稿技能");
      await page.locator('.home-plugins__skill-card--local:has-text("E2E-草稿技能")').waitFor({ state: "visible", timeout: 10_000 });

      // 验证整套件期间无未捕获 JS 错误及技能相关 console.error
      expect(pageErrors).toEqual([]);
      expect(consoleErrors).toEqual([]);
    },
    60_000,
  );
});
