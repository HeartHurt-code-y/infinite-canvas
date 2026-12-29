#!/usr/bin/env bun
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const marketplace = JSON.parse(
  readFileSync(join(repoRoot, ".agents", "plugins", "marketplace.json"), "utf8"),
);
const pluginName = "infinite-canvas";
const appId = "com.infinitecanvas.desktop";
const dataDir =
  process.platform === "win32"
    ? join(process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), appId)
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support", appId)
      : join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), appId);
const tokenPath = join(dataDir, "canvas-mcp-token");
const marketRoot = join(dataDir, "codex-marketplace");
const pluginDir = join(marketRoot, "plugins", pluginName);

if (!existsSync(tokenPath)) {
  // 与桌面服务共用同一份令牌，首次安装可早于应用首次启动。
  mkdirSync(dataDir, { recursive: true });
  try {
    writeFileSync(tokenPath, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}
const token = readFileSync(tokenPath, "utf8").trim();
if (!/^[a-z0-9]{32,}$/i.test(token)) {
  console.error("画布 MCP 令牌格式无效，请重启无限画布后重试。");
  process.exit(1);
}

const mcp = {
  $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  mcpServers: {
    "infinite-canvas": {
      type: "streamable-http",
      url: `http://127.0.0.1:47823/mcp/${token}`,
    },
  },
};
for (const file of [
  ".agents/plugins/marketplace.json",
  "plugins/infinite-canvas/plugin.json",
  "plugins/infinite-canvas/assets/icon.png",
  "plugins/infinite-canvas/skills/infinite-canvas/SKILL.md",
]) {
  const target = join(marketRoot, file);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(join(repoRoot, file), target);
}
writeFileSync(join(pluginDir, "mcp.json"), JSON.stringify(mcp, null, 2) + "\n", { mode: 0o600 });
console.log("已生成 Codex 插件的本地 MCP 配置。");

if (!process.argv.includes("--install")) process.exit(0);

function runCodex(args, cwd = marketRoot) {
  const result = spawnSync("codex", ["plugin", ...args, "--json"], {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  if (result.error) throw new Error(`无法运行 Codex CLI：${result.error.message}`);
  if (result.status !== 0) throw new Error(result.stderr.trim() || "Codex CLI 执行失败。");
  return JSON.parse(result.stdout);
}

function registerMarketplace() {
  const add = ["marketplace", "add", "."];
  try {
    runCodex(add);
  } catch (error) {
    if (!error.message.includes("already added from a different source")) throw error;
    const old = runCodex(["marketplace", "list"]).marketplaces.find(
      (item) => item.name === marketplace.name,
    )?.root;
    if (!old || !existsSync(join(old, "scripts", "install-codex-plugin.mjs"))) throw error;
    const manifest = readFileSync(join(old, ".agents", "plugins", "marketplace.json"), "utf8");
    if (!isDeepStrictEqual(JSON.parse(manifest), marketplace)) throw error;
    runCodex(["marketplace", "remove", marketplace.name]);
    try {
      runCodex(add);
    } catch (failure) {
      runCodex(add, old);
      throw failure;
    }
  }
}

try {
  registerMarketplace();
  if (process.argv.includes("--marketplace-only")) {
    console.log("已更新本地插件市场，保留原有启用状态。");
    process.exit(0);
  }
  const id = `${pluginName}@${marketplace.name}`;
  runCodex(["add", id]);
  if (!runCodex(["list"]).installed.some((item) => item.pluginId === id && item.enabled)) {
    throw new Error("未检测到已启用的无限画布插件，请在 Codex 的插件设置中检查。");
  }
  console.log("已安装并启用「无限画布」，请在 Codex 新会话中使用。");
} catch (error) {
  console.error(error.message.replaceAll(token, "[已隐藏令牌]"));
  process.exit(1);
}
