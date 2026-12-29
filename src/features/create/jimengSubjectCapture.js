(() => {
  if (location.origin !== "https://jimeng.jianying.com" || window.top !== window) {
    alert("请在已登录的原站「资产和主体 → 主体」页面运行。");
    return;
  }
  if (document.getElementById("infinite-canvas-subject-sync")) return;

  const panel = document.createElement("div");
  panel.id = "infinite-canvas-subject-sync";
  panel.style.cssText = "position:fixed;right:24px;top:90px;z-index:2147483647;max-width:340px;padding:16px;background:#222;color:#fff;border:1px solid #888;border-radius:12px;font:14px/1.6 sans-serif;box-shadow:0 8px 28px #0009";
  const message = document.createElement("div");
  message.textContent = "无限画布 · 切换一次主体类型，再选「全部」，从头加载主体列表。";
  const copy = document.createElement("button");
  copy.textContent = "复制主体快照";
  copy.disabled = true;
  const close = document.createElement("button");
  close.textContent = "关闭";
  panel.append(message, copy, close);
  document.body.append(panel);

  const pages = new Map();
  let snapshot;
  const originalFetch = window.fetch;
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSend = XMLHttpRequest.prototype.send;
  const xhrUrls = new WeakMap();
  let timeout;
  function finish() {
    clearTimeout(timeout);
    if (window.fetch === monitoredFetch) window.fetch = originalFetch;
    if (XMLHttpRequest.prototype.open === monitoredOpen) XMLHttpRequest.prototype.open = originalOpen;
    if (XMLHttpRequest.prototype.send === monitoredSend) XMLHttpRequest.prototype.send = originalSend;
    panel.remove();
  }

  function queryOf(url, body) {
    try {
      const target = new URL(url, location.href);
      if (target.origin !== location.origin || target.pathname !== "/mweb/v1/dreamina_subject/get") return null;
      const query = JSON.parse(body);
      return query.subject_source === "mine" && !query.category && Number.isSafeInteger(query.cursor) ? query : null;
    } catch {
      return null;
    }
  }

  function collect(query, response) {
    if (String(response?.ret) !== "0" || !Array.isArray(response.data?.data_list)) return;
    if (query.cursor === 0) pages.clear();
    if (query.cursor !== 0 && !pages.has(0)) return;
    pages.set(query.cursor, response.data);
    const visited = new Set();
    const subjects = new Map();
    let cursor = 0;
    while (!visited.has(cursor) && pages.has(cursor)) {
      const page = pages.get(cursor);
      visited.add(cursor);
      for (const row of page.data_list) {
        const subject = row.content;
        if (typeof row.subject_id !== "string" || typeof subject?.name !== "string") continue;
        const images = [subject.main_image, ...(Array.isArray(subject.auxiliary_images) ? subject.auxiliary_images : [])]
          .map(image => image?.image_url)
          .filter(url => typeof url === "string");
        subjects.set(row.subject_id, {
          id: row.subject_id, name: subject.name, description: subject.description,
          category: subject.category ?? row.category, images: [...new Set(images)],
        });
      }
      if (!page.has_more) {
        snapshot = JSON.stringify({ source: "jimeng-subjects", version: 1, subjects: [...subjects.values()] });
        copy.disabled = false;
        message.textContent = `无限画布 · 已从登录态读取 ${subjects.size} 个自有主体。复制后回到创作台粘贴。`;
        return;
      }
      cursor = page.next_cursor;
    }
    snapshot = undefined;
    copy.disabled = true;
    message.textContent = `无限画布 · 已读取 ${subjects.size} 个主体。向下滚动主体列表以加载剩余页。`;
  }

  function monitoredFetch(input, init) {
    let query;
    try {
      const url = typeof input === "object" ? input.url ?? input.href : input;
      if (typeof init?.body === "string") query = Promise.resolve(queryOf(url, init.body));
      else if (input instanceof Request && new URL(url, location.href).pathname === "/mweb/v1/dreamina_subject/get") {
        query = input.clone().text().then(body => queryOf(url, body));
      }
    } catch {}
    const request = Reflect.apply(originalFetch, this, arguments);
    if (query) void Promise.all([query, request]).then(async ([value, response]) => {
      if (value) collect(value, await response.clone().json());
    }).catch(() => {});
    return request;
  }
  function monitoredOpen(method, url) {
    xhrUrls.set(this, url);
    return Reflect.apply(originalOpen, this, arguments);
  }
  function monitoredSend(body) {
    const url = xhrUrls.get(this);
    const query = url && queryOf(url, body);
    if (query) this.addEventListener("load", () => {
      try { collect(query, this.responseType === "json" ? this.response : JSON.parse(this.responseText)); } catch {}
    }, { once: true });
    return Reflect.apply(originalSend, this, arguments);
  }

  window.fetch = monitoredFetch;
  XMLHttpRequest.prototype.open = monitoredOpen;
  XMLHttpRequest.prototype.send = monitoredSend;
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(snapshot);
      finish();
    } catch {
      message.textContent = "浏览器未允许复制。请保持此原站标签页在前台，再点击复制。";
    }
  };
  close.onclick = finish;
  timeout = setTimeout(finish, 10 * 60 * 1000);
})();
