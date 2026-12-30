import { copyFile, lstat, mkdir, mkdtemp, readdir, rm, rmdir, stat, utimes } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import canvasPage from "../index.html";
import createPage from "../create.html";
import { frontendAssetPaths } from "../src/lib/frontendAssets";
import { devGatewaySignature, devGatewaySignatureHeader, startBunDevGateway } from "./bunDevServer";

const root = fileURLToPath(new URL("../", import.meta.url));
const gatewaySignature = devGatewaySignature(root);
const publicDir = join(root, "public");
const dist = join(root, "dist");
const workerName = "createCutoutMask.worker";
const workerPath = `${frontendAssetPaths.cutout}${workerName}.js`;
const workerEntry = join(root, "src/features/create", `${workerName}.ts`);
const images = [
  [frontendAssetPaths.filmGuidance, "src/features/workspace/assets/film-guidance"],
  [frontendAssetPaths.motionCovers, "src/features/create/assets/motion"],
  [frontendAssetPaths.shortDramaHighlights, "src/features/create/assets/short-drama"],
  [frontendAssetPaths.shortDramaStyles, "src/features/create/assets/short-drama/styles"],
  [frontendAssetPaths.shortDramaTopics, "src/features/create/drama-topic-data/covers"],
] as const;
const files = new Map([
  [`${frontendAssetPaths.promptLibrary}cases.json`, "shared/gpt-image-prompt-library/cases.json"],
  [`${frontendAssetPaths.promptLibrary}style-library.json`, "shared/gpt-image-prompt-library/style-library.json"],
  [`${frontendAssetPaths.cutout}u2netp.onnx`, "src/features/create/assets/u2netp/u2netp.onnx"],
  [`${frontendAssetPaths.cutout}ort-wasm-simd-threaded.mjs`, "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs"],
  [`${frontendAssetPaths.cutout}ort-wasm-simd-threaded.wasm`, "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm"],
]);

function assetPath(url: string): string | undefined {
  const direct = files.get(url);
  if (direct) return join(root, direct);
  for (const [prefix, relative] of images) {
    if (!url.startsWith(prefix)) continue;
    const name = url.slice(prefix.length);
    return name.endsWith(".webp") && !name.includes("/") ? join(root, relative, name) : undefined;
  }
  return join(publicDir, url.slice(1));
}

function requestPath(request: Request): string | undefined {
  try {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    if (!/[\\:\0]/.test(pathname) && !pathname.split("/").some(part => /[. ]$/.test(part))) return pathname;
  } catch {
    // Invalid URL encoding.
  }
  return undefined;
}

async function serveFile(request: Request, path: string | undefined): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  if (!path) return new Response(null, { status: 404 });
  const file = Bun.file(path);
  if (!await file.exists()) return new Response(null, { status: 404 });
  const headers = new Headers({ "Content-Type": file.type, "Accept-Ranges": "bytes" });
  const range = request.headers.get("Range");
  const match = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (match) {
    const first = match[1] ?? "";
    const last = match[2] ?? "";
    const start = first ? Number(first) : Math.max(0, file.size - Number(last));
    const end = first && last ? Math.min(file.size, Number(last) + 1) : file.size;
    if (start >= end || !Number.isSafeInteger(start)) {
      headers.set("Content-Range", `bytes */${file.size}`);
      return new Response(null, { status: 416, headers });
    }
    headers.set("Content-Range", `bytes ${start}-${end - 1}/${file.size}`);
    headers.set("Content-Length", String(end - start));
    return new Response(request.method === "HEAD" ? null : file.slice(start, end), { status: 206, headers });
  }
  headers.set("Content-Length", String(file.size));
  return new Response(request.method === "HEAD" ? null : file, { headers });
}

function buildWorker(production: boolean, outdir?: string) {
  return Bun.build({
    entrypoints: [workerEntry],
    target: "browser",
    format: "esm",
    naming: workerPath.slice(1),
    ...(outdir ? { outdir } : {}),
    minify: production && !process.env["TAURI_ENV_DEBUG"],
    env: "disable",
    define: { "process.env.NODE_ENV": JSON.stringify(production ? "production" : "development") },
  });
}

function portFor(preview: boolean) {
  const port = Number((preview ? process.env["CANVAS_PREVIEW_PORT"] : process.env["CANVAS_DEV_PORT"]) ?? process.env["PORT"] ?? (preview ? 4173 : 1420));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`无效的前端端口 ${port}`);
  return port;
}

async function startDev() {
  const port = portFor(false);
  const hostname = process.env["TAURI_DEV_HOST"] || (process.platform === "win32" ? "::1" : "127.0.0.1");
  const bun = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    development: { hmr: true, console: true },
    routes: {
      "/": canvasPage,
      "/index.html": canvasPage,
      "/create.html": createPage,
    },
  });
  try {
    // Bun can change the canvas client generation when it first adds the other page's graph.
    // Compile the smaller page before the desktop requests the canvas so its first cache stays valid.
    const createEntry = await fetch(new URL("/create.html", bun.url));
    await createEntry.arrayBuffer();
    const server = await startBunDevGateway(bun, hostname, port, root, async request => {
      const path = requestPath(request);
      if (path === "/__canvas-dev" && request.method === "GET") {
        return new Response("infinite-canvas bun", {
          headers: { [devGatewaySignatureHeader]: gatewaySignature },
        });
      }
      if (path === workerPath && request.method === "GET") {
        const result = await buildWorker(false);
        const script = result.outputs.find(output => output.kind === "entry-point");
        if (!script) throw new Error("抠图 Worker 编译未生成入口脚本。");
        return new Response(script, { headers: { "Content-Type": "text/javascript; charset=utf-8" } });
      }
      return serveFile(request, path && assetPath(path));
    });
    console.log(`[frontend] Bun ${Bun.version} ${server.url}`);
  } catch (error) {
    await bun.stop(true);
    throw error;
  }
}

function startPreview() {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: portFor(true),
    development: false,
    fetch(request) {
      const path = requestPath(request);
      return serveFile(request, path && join(dist, path === "/" ? "index.html" : path.slice(1)));
    },
  });
  console.log(`[frontend] Bun preview ${server.url}`);
}

const SYNC_CONCURRENCY = 16;

async function collectFiles(baseDir: string, prefix = "", out = new Map<string, string>()): Promise<Map<string, string>> {
  const dir = prefix ? join(baseDir, prefix) : baseDir;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      await collectFiles(baseDir, rel, out);
    } else if (entry.isSymbolicLink()) {
      const info = await stat(full);
      if (info.isDirectory()) await collectFiles(baseDir, rel, out);
      else out.set(rel, full);
    } else {
      out.set(rel, full);
    }
  }
  return out;
}

async function runPool<T>(items: T[], worker: (item: T) => Promise<void>) {
  let index = 0;
  const count = Math.min(SYNC_CONCURRENCY, items.length);
  await Promise.all(Array.from({ length: count }, async () => {
    while (index < items.length) {
      const item = items[index++];
      if (item !== undefined) await worker(item);
    }
  }));
}

async function collectStaticAssets() {
  const assets = await collectFiles(publicDir);
  for (const [prefix, relative] of images) {
    const from = join(root, relative);
    const toPrefix = prefix.slice(1).replace(/\/+$/, "");
    for await (const name of new Bun.Glob("*.webp").scan({ cwd: from, onlyFiles: true })) {
      assets.set(`${toPrefix}/${name}`, join(from, name));
    }
  }
  for (const [url, source] of files) {
    assets.set(url.slice(1), join(root, source));
  }
  return assets;
}

async function pruneDist(dir: string, prefix: string, expected: Map<string, string>, keepDirs: Set<string>): Promise<{ empty: boolean; removed: number }> {
  let empty = true;
  let removed = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const child = await pruneDist(full, rel, expected, keepDirs);
      removed += child.removed;
      if (child.empty && !keepDirs.has(rel)) {
        await rmdir(full);
      } else {
        empty = false;
      }
    } else if (expected.has(rel)) {
      empty = false;
    } else {
      await rm(full, { force: true });
      removed++;
    }
  }
  return { empty, removed };
}

async function syncDist(expected: Map<string, string>) {
  await mkdir(dist, { recursive: true });
  const keepDirs = new Set<string>();
  for (const rel of expected.keys()) {
    let slash = rel.lastIndexOf("/");
    while (slash > 0) {
      const parent = rel.slice(0, slash);
      if (keepDirs.has(parent)) break;
      keepDirs.add(parent);
      slash = parent.lastIndexOf("/");
    }
  }
  const { removed } = await pruneDist(dist, "", expected, keepDirs);
  await runPool([...keepDirs], async rel => {
    await mkdir(join(dist, rel), { recursive: true });
  });
  let updated = 0;
  let skipped = 0;
  await runPool([...expected.entries()], async ([rel, src]) => {
    const dst = join(dist, rel);
    const srcStat = await stat(src);
    try {
      const dstStat = await lstat(dst);
      // Match both size and mtime so rolled-back same-size assets still refresh.
      if (dstStat.isFile() && dstStat.size === srcStat.size && Math.abs(dstStat.mtimeMs - srcStat.mtimeMs) < 1) {
        skipped++;
        return;
      }
      if (!dstStat.isFile()) await rm(dst, { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    await copyFile(src, dst);
    await utimes(dst, srcStat.atimeMs / 1000, srcStat.mtimeMs / 1000);
    updated++;
  });
  return { updated, skipped, removed };
}

async function buildFrontend() {
  const cache = join(root, ".cache");
  await mkdir(cache, { recursive: true });
  const staged = await mkdtemp(join(cache, "frontend-"));
  const debug = Boolean(process.env["TAURI_ENV_DEBUG"]);
  try {
    const [, , staticAssets] = await Promise.all([
      Bun.build({
        entrypoints: [resolve(root, "index.html"), resolve(root, "create.html")],
        outdir: staged,
        target: "browser",
        format: "esm",
        splitting: true,
        minify: !debug,
        sourcemap: debug ? "linked" : "none",
        env: "disable",
        define: {
          "process.env.NODE_ENV": '"production"',
          "globalThis.__CANVAS_FEATURE_CATALOG_URL__": JSON.stringify(process.env["CANVAS_FEATURE_CATALOG_URL"] ?? ""),
        },
        naming: { entry: "[name].[ext]", chunk: "_app/[name]-[hash].[ext]", asset: "_app/[name]-[hash].[ext]" },
      }),
      buildWorker(true, staged),
      collectStaticAssets(),
    ]);
    const expected = await collectFiles(staged);
    for (const [rel, src] of staticAssets) expected.set(rel, src);
    const { updated, skipped, removed } = await syncDist(expected);
    console.log(`[frontend] Bun 同步 ${dist}（更新 ${updated}，跳过 ${skipped}，删除 ${removed}）`);
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

switch (process.argv[2]) {
  case "dev": await startDev(); break;
  case "preview": startPreview(); break;
  case "build": await buildFrontend(); break;
  default: throw new Error("用法 bun scripts/frontend.ts dev|preview|build");
}
