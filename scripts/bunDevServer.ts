import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Server, ServerWebSocket } from "bun";
import { bunDevChunkPrefix, chunkSourceMap, decodeNativeSourceMap, splitBunDevClient, type BunDevChunk, type DecodedNativeSourceMap } from "./bunDevChunks";

interface ClientScript {
  readonly body: string;
  readonly etag: string;
  readonly startup: readonly string[];
}

interface MapRegion {
  readonly nativePath: string;
  readonly regions: BunDevChunk["regions"];
}

type Frame = string | Buffer;
interface Relay {
  readonly url: string;
  readonly pending: Frame[];
  socket?: WebSocket;
}

const immutable = "private, max-age=31536000, immutable";
const scriptType = "text/javascript; charset=utf-8";
const nativeClient = /^\/_bun\/client\/[\w-]+\.js$/;
const chunkName = /^(?:app|vendor|lazy)-[a-f\d]{24}\.js$/;
const devCssAsset = /^\/_bun\/asset\/[a-f\d]{16}\.css$/;
const devCssHrefPattern = /href="(\/_bun\/asset\/[a-f\d]{16}\.css)"/g;
export const devGatewaySignatureHeader = "X-Canvas-Dev-Signature";

/** 计算开发网关脚本内容指纹，避免 dev-server 误复用修改前的旧进程。 */
export function devGatewaySignature(root: string): string {
  const hash = createHash("sha256");
  for (const name of ["frontend.ts", "bunDevServer.ts", "bunDevChunks.ts"]) {
    hash.update(name);
    hash.update("\0");
    hash.update(readFileSync(join(root, "scripts", name)));
  }
  return hash.digest("hex").slice(0, 16);
}

function cssVersionToken(etag: string) {
  return etag.trim().replace(/^W\//, "").replace(/^"|"$/g, "");
}

class DevCssVersions {
  private readonly etags = new Map<string, string>();
  private readonly inflight = new Map<string, Promise<string | undefined>>();

  constructor(private readonly upstream: URL) {}

  async resolve(html: string): Promise<ReadonlyMap<string, string>> {
    const paths = new Set<string>();
    for (const match of html.matchAll(devCssHrefPattern)) {
      const path = match[1];
      if (path) paths.add(path);
    }
    const versions = new Map<string, string>();
    await Promise.all([...paths].map(async path => {
      const version = await this.versionOf(path);
      if (version) versions.set(path, version);
    }));
    return versions;
  }

  private versionOf(path: string): Promise<string | undefined> {
    const existing = this.inflight.get(path);
    if (existing) return existing;
    const job = this.probe(path).finally(() => {
      if (this.inflight.get(path) === job) this.inflight.delete(path);
    });
    this.inflight.set(path, job);
    return job;
  }

  private async probe(path: string): Promise<string | undefined> {
    const previous = this.etags.get(path);
    try {
      // 上游 Bun 对 /_bun/asset/*.css 的 HEAD 返回 404，这里用 GET + If-None-Match 轻量取 ETag。
      const response = await fetch(new URL(path, this.upstream), {
        headers: previous ? { "If-None-Match": previous } : undefined,
      });
      await response.body?.cancel();
      const next = response.headers.get("ETag");
      if (response.status === 304) return previous ? cssVersionToken(previous) : undefined;
      if (!response.ok || !next) return previous ? cssVersionToken(previous) : undefined;
      this.etags.set(path, next);
      return cssVersionToken(next);
    } catch {
      return previous ? cssVersionToken(previous) : undefined;
    }
  }
}

function etagMatches(request: Request, etag: string) {
  return request.headers.get("If-None-Match")?.split(",").some(tag => {
    const value = tag.trim();
    return value === "*" || value.replace(/^W\//, "") === etag;
  });
}

function serveImmutableOrValidated(request: Request, body: string | Blob, etag: string, cacheControl: string) {
  const headers = new Headers({ "Content-Type": scriptType, "Cache-Control": cacheControl, ETag: etag });
  if (etagMatches(request, etag)) return new Response(null, { status: 304, headers });
  if (request.method === "HEAD") return new Response(null, { headers });
  return new Response(body, { headers });
}

class DevScripts {
  private readonly clients = new Map<string, Promise<ClientScript | null>>();
  private readonly maps = new Map<string, MapRegion>();
  private readonly nativeMaps = new Map<string, Promise<DecodedNativeSourceMap | null>>();

  constructor(private readonly upstream: URL, private readonly directory: string) {}

  async preload(pathname: string) {
    const script = await this.clients.get(pathname);
    return script?.startup ?? [];
  }

  async client(request: Request, pathname: string): Promise<Response> {
    let job = this.clients.get(pathname);
    if (!job) {
      job = this.prepareClient(pathname);
      this.clients.set(pathname, job);
      // New revisions receive new native URLs. Retain the frequently opened windows' entries.
      if (this.clients.size > 12) this.clients.delete(this.clients.keys().next().value!);
    }
    try {
      const client = await job;
      if (!client) { this.clients.delete(pathname); return new Response(null, { status: 404 }); }
      return serveImmutableOrValidated(request, client.body, client.etag, "private, no-cache");
    } catch (error) {
      if (this.clients.get(pathname) === job) this.clients.delete(pathname);
      throw error;
    }
  }

  private async prepareClient(pathname: string): Promise<ClientScript | null> {
    const response = await fetch(new URL(pathname, this.upstream));
    if (!response.ok) return null;
    let body = await response.text();
    let startup: readonly string[] = [];
    try {
      const bundle = splitBunDevClient(body);
      await Promise.all(bundle.chunks.map(chunk => this.storeChunk(chunk)));
      for (const chunk of bundle.chunks) {
        if (bundle.sourceMap) this.maps.set(`${basename(chunk.url)}.map`, { nativePath: bundle.sourceMap, regions: chunk.regions });
      }
      body = bundle.wrapper;
      startup = bundle.startup;
    } catch (error) {
      // Keep the development page working if a newer Bun changes its generated runtime format.
      console.warn(`[frontend] Bun chunking fell back for ${pathname}`, error);
    }
    return { body, startup, etag: `"${Bun.CryptoHasher.hash("sha256", body, "hex")}"` };
  }

  private async storeChunk(chunk: BunDevChunk) {
    const destination = join(this.directory, basename(chunk.url));
    if (await Bun.file(destination).exists()) return;
    const temporary = `${destination}.${crypto.randomUUID()}.tmp`;
    try {
      await Bun.write(temporary, chunk.code);
      await rename(temporary, destination);
    } catch (error) {
      // The other HTML entry may have published the same content while this write was in flight.
      if (!await Bun.file(destination).exists()) throw error;
    } finally {
      await rm(temporary, { force: true });
    }
  }

  async chunk(request: Request, pathname: string): Promise<Response> {
    const name = pathname.slice(bunDevChunkPrefix.length);
    if (name.endsWith(".js.map")) {
      const recipe = this.maps.get(name);
      if (!recipe) return new Response(null, { status: 404 });
      const original = await this.sourceMap(recipe.nativePath);
      return original ? Response.json(chunkSourceMap(recipe.regions, original)) : new Response(null, { status: 404 });
    }
    if (!chunkName.test(name)) return new Response(null, { status: 404 });
    const file = Bun.file(join(this.directory, name));
    if (!await file.exists()) return new Response(null, { status: 404 });
    return serveImmutableOrValidated(request, file, `"${name}"`, immutable);
  }

  private sourceMap(pathname: string) {
    let job = this.nativeMaps.get(pathname);
    if (!job) {
      job = fetch(new URL(pathname, this.upstream)).then(async response => response.ok ? decodeNativeSourceMap(await response.json()) : null);
      this.nativeMaps.set(pathname, job);
      if (this.nativeMaps.size > 2) this.nativeMaps.delete(this.nativeMaps.keys().next().value!);
    }
    return job;
  }
}

function openRelay(client: ServerWebSocket<Relay>) {
  const socket = new WebSocket(client.data.url);
  client.data.socket = socket;
  socket.binaryType = "arraybuffer";
  socket.onopen = () => {
    for (const frame of client.data.pending.splice(0)) socket.send(frame);
  };
  socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) => { client.send(data); };
  socket.onclose = () => { client.close(); };
  socket.onerror = () => { client.close(1011, "Bun HMR connection failed"); };
}

export async function startBunDevGateway(
  upstream: Server<undefined>,
  hostname: string,
  port: number,
  root: string,
  localAsset: (request: Request) => Promise<Response>,
) {
  const directory = join(root, ".cache", "bun-dev-chunks");
  await mkdir(directory, { recursive: true });
  const scripts = new DevScripts(upstream.url, directory);
  const cssVersions = new DevCssVersions(upstream.url);
  return Bun.serve<Relay>({
    hostname,
    port,
    development: false,
    async fetch(request, server) {
      const { pathname, search } = new URL(request.url);
      const isRead = request.method === "GET" || request.method === "HEAD";
      const isPage = pathname === "/" || pathname === "/index.html" || pathname === "/create.html";
      if (isRead && pathname.startsWith(bunDevChunkPrefix)) return scripts.chunk(request, pathname);
      if (isRead && nativeClient.test(pathname)) return scripts.client(request, pathname);
      if (pathname === "/_bun/hmr" && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
        const url = new URL(`${pathname}${search}`, upstream.url);
        url.protocol = "ws:";
        if (server.upgrade(request, { data: { url: url.href, pending: [] } })) return;
        return new Response("Unable to connect Bun HMR", { status: 400 });
      }
      if (pathname.startsWith("/_bun/") || isPage) {
        const upstreamUrl = new URL(`${pathname}${search}`, upstream.url).href;
        let upstreamRequest: Request;
        if (isPage && request.method === "GET") {
          // 剥离条件头，避免 CSS 内容变化而 HTML 未变时误回 304 导致浏览器沿用旧 ?v= 版本。
          const headers = new Headers(request.headers);
          headers.delete("If-None-Match");
          headers.delete("If-Modified-Since");
          upstreamRequest = new Request(upstreamUrl, { method: "GET", headers });
        } else {
          upstreamRequest = new Request(upstreamUrl, request);
        }
        const response = await fetch(upstreamRequest);
        if (isPage && request.method === "GET" && response.ok) {
          const html = await response.text();
          const versions = await cssVersions.resolve(html);
          const headers = new Headers(response.headers);
          headers.delete("Content-Length");
          headers.delete("Content-Encoding");
          headers.delete("ETag");
          headers.set("Cache-Control", "private, no-cache");
          const rewritten = new HTMLRewriter()
            .on("link[rel=\"stylesheet\"]", {
              element(element) {
                const href = element.getAttribute("href");
                if (!href || !devCssAsset.test(href)) return;
                const version = versions.get(href);
                if (version) element.setAttribute("href", `${href}?v=${encodeURIComponent(version)}`);
              },
            })
            .on("script[data-bun-dev-server-script]", {
              async element(element) {
                const path = element.getAttribute("src");
                if (!path) return;
                for (const url of await scripts.preload(path)) {
                  element.before(`<link rel="modulepreload" href="${url}">`, { html: true });
                }
              },
            })
            .transform(new Response(html, { status: response.status, headers }));
          return rewritten;
        }
        if (isRead && (response.ok || response.status === 304) && /^\/_bun\/asset\/[a-f\d]{16}\./.test(pathname)) {
          // Bun 开发模式的 /_bun/asset/<id>.* URL 不随内容变化（仅 ETag 变化），禁设 immutable 以免 WebView2 卡死在旧 CSS。
          const headers = new Headers(response.headers);
          headers.set("Cache-Control", "private, no-cache");
          const etag = headers.get("ETag");
          if (etag && etagMatches(request, etag)) {
            await response.body?.cancel();
            headers.delete("Content-Length");
            return new Response(null, { status: 304, headers });
          }
          return new Response(response.body, { status: response.status, headers });
        }
        return response;
      }
      return localAsset(request);
    },
    websocket: {
      open: openRelay,
      message(client, frame) {
        const { socket, pending } = client.data;
        if (socket?.readyState === WebSocket.OPEN) socket.send(frame);
        else if (socket?.readyState === WebSocket.CONNECTING) pending.push(frame);
      },
      close(client) { client.data.socket?.close(); },
    },
  });
}
