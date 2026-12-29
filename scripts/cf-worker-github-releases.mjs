// 可选：免费 Cloudflare Worker 反代脚本（替代公共镜像 gh-proxy.org，更稳定）。
//
// 部署步骤：
//   1. 登录 Cloudflare Dashboard -> Workers & Pages -> Create Worker
//   2. 粘贴本文件全部内容并部署，绑定一个自定义域名（如 updates.yourdomain.com）
//   3. 将 src-tauri/tauri.conf.json 与 src-tauri/tauri.online.conf.json 中 endpoints[0] 改为：
//      https://updates.yourdomain.com/releases/download/updates/{{target}}-{{arch}}-latest.json
//      https://updates.yourdomain.com/releases/download/updates/{{target}}-{{arch}}-online-latest.json
//   4. 保留 endpoints[1] 为 GitHub 官方直链作为兜底。
//
// 特性：
//   - 仅代理 HeartHurt-code-y/infinite-canvas 的 /releases/download/ 路径，防止被他人盗刷。
//   - 自动将 JSON 清单中的 github.com 下载链接重写为本 Worker 域名，安装包与差分对象同步走加速。
//   - 透传 Range 请求头与流式响应体，支持大文件断点续传，不占用 Worker 内存。

const OWNER = "HeartHurt-code-y";
const REPO = "infinite-canvas";
const UPSTREAM_PREFIX = `https://github.com/${OWNER}/${REPO}/releases/download/`;

export default {
  async fetch(request) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    const reqUrl = new URL(request.url);
    if (!reqUrl.pathname.startsWith("/releases/download/")) {
      return new Response("Not Found", { status: 404 });
    }
    const relative = reqUrl.pathname.slice("/releases/download/".length);
    if (!relative || relative.includes("..")) {
      return new Response("Bad Request", { status: 400 });
    }

    const upstreamHeaders = new Headers();
    const range = request.headers.get("range");
    if (range) upstreamHeaders.set("range", range);
    upstreamHeaders.set("user-agent", "infinite-canvas-cf-worker");

    const upstreamRes = await fetch(`${UPSTREAM_PREFIX}${relative}`, {
      method: request.method,
      headers: upstreamHeaders,
      redirect: "follow",
    });

    const isJson = relative.endsWith(".json");
    if (isJson && upstreamRes.ok && request.method === "GET") {
      const text = await upstreamRes.text();
      const rewritten = text.replaceAll(
        UPSTREAM_PREFIX,
        `${reqUrl.origin}/releases/download/`,
      );
      return new Response(rewritten, {
        status: upstreamRes.status,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "public, max-age=60",
          "access-control-allow-origin": "*",
        },
      });
    }

    const headers = new Headers(upstreamRes.headers);
    headers.set("access-control-allow-origin", "*");
    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers,
    });
  },
};
