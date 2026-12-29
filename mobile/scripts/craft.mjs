import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";

const candidates = [
  process.env.CRAFT_ANYTHING_CLI,
  join(
    homedir(),
    ".local",
    "craft-anything",
    "craft-anything-0.6.1-windows-x64-portable",
    "craft-anything-cli.exe",
  ),
].filter(Boolean);

const binary = candidates.find((candidate) => existsSync(candidate)) || "craft-anything-cli";
const args = process.argv.slice(2);

const child = spawn(binary, args, {
  stdio: "inherit",
  windowsHide: true,
});

child.on("error", (error) => {
  console.error(`Craft Anything CLI 启动失败（${binary}）：${error.message}`);
  process.exitCode = 1;
});

child.on("close", (code) => {
  process.exitCode = code ?? 1;
});
