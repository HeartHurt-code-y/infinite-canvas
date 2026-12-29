import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";

const projectRoot = new URL("../", import.meta.url);
const { packageManager } = await Bun.file(new URL("package.json", projectRoot)).json();
const bunVersion = packageManager.slice("bun@".length);
if (Bun.version !== bunVersion) {
  console.error(`本项目使用 Bun ${bunVersion}。请安装该版本后运行 bun install 和 bun run typecheck。`);
  process.exit(1);
}

const root = fileURLToPath(projectRoot);
const appThreads = String(Math.min(8, availableParallelism()));

for (const [project, threads] of [["tsconfig.json", appThreads], ["tsconfig.node.json", "1"]]) {
  const result = Bun.spawnSync(
    [process.execPath, "check", "--no-script", "-p", project, "--threads", threads],
    { cwd: root, stdout: "inherit", stderr: "inherit", windowsHide: true },
  );
  if (!result.success) {
    process.exitCode = result.exitCode || 1;
    break;
  }
}
