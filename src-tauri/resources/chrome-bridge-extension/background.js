const HOST_NAME = "com.infinite_canvas.chrome_bridge";
let port = null;

function connectNative() {
  if (port) return port;
  try {
    const next = chrome.runtime.connectNative(HOST_NAME);
    port = next;
    next.onMessage.addListener((message) => { void handleCommand(message); });
    next.onDisconnect.addListener(() => {
      port = null;
      setTimeout(() => { connectNative(); }, 1500);
    });
  } catch (error) {
    port = null;
    setTimeout(() => { connectNative(); }, 3000);
  }
  return port;
}

chrome.runtime.onInstalled.addListener(() => { connectNative(); });
chrome.runtime.onStartup.addListener(() => { connectNative(); });
chrome.alarms.create("icc-bridge-keepalive", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(() => { connectNative(); });
connectNative();

async function handleCommand(message) {
  if (!message || typeof message !== "object" || !message.id) return;
  let result;
  try {
    result = await executeCommand(message.action, message.args || {});
  } catch (error) {
    result = { ok: false, error: error && error.message ? error.message : String(error) };
  }
  const activePort = connectNative();
  if (activePort) {
    try { activePort.postMessage({ id: message.id, result }); } catch (error) {}
  }
}

async function resolveTab(rawId) {
  if (rawId === undefined || rawId === null || rawId === "") {
    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!active || active.id === undefined) throw new Error("没有活动标签页");
    return active;
  }
  return chrome.tabs.get(Number(rawId));
}

function assertUrl(url) {
  if (url === "about:blank") return url;
  if (!/^https?:\/\//i.test(url)) throw new Error("仅支持 http / https / about:blank 地址");
  return url;
}

async function withDebugger(tabId, work) {
  const target = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, "1.3");
    attached = true;
  } catch (error) {
    // 另一个调试会话已附加时沿用现有会话。
  }
  try {
    return await work(target);
  } finally {
    if (attached) {
      try { await chrome.debugger.detach(target); } catch (error) {}
    }
  }
}

function sendDebugger(target, method, params) {
  return chrome.debugger.sendCommand(target, method, params || {});
}

const KEY_DEFS = {
  ENTER: ["Enter", "Enter", 13, "\r"],
  RETURN: ["Enter", "Enter", 13, "\r"],
  TAB: ["Tab", "Tab", 9, null],
  ESC: ["Escape", "Escape", 27, null],
  ESCAPE: ["Escape", "Escape", 27, null],
  SPACE: [" ", "Space", 32, " "],
  BACKSPACE: ["Backspace", "Backspace", 8, null],
  DELETE: ["Delete", "Delete", 46, null],
  DEL: ["Delete", "Delete", 46, null],
  UP: ["ArrowUp", "ArrowUp", 38, null],
  DOWN: ["ArrowDown", "ArrowDown", 40, null],
  LEFT: ["ArrowLeft", "ArrowLeft", 37, null],
  RIGHT: ["ArrowRight", "ArrowRight", 39, null],
  HOME: ["Home", "Home", 36, null],
  END: ["End", "End", 35, null],
  PGUP: ["PageUp", "PageUp", 33, null],
  PAGEUP: ["PageUp", "PageUp", 33, null],
  PGDN: ["PageDown", "PageDown", 34, null],
  PAGEDOWN: ["PageDown", "PageDown", 34, null],
  INSERT: ["Insert", "Insert", 45, null],
  COMMA: [",", "Comma", 188, ","],
  PERIOD: [".", "Period", 190, "."],
  SLASH: ["/", "Slash", 191, "/"],
  SEMICOLON: [";", "Semicolon", 186, ";"],
  APOSTROPHE: ["'", "Quote", 222, "'"],
  LBRACKET: ["[", "BracketLeft", 219, "["],
  RBRACKET: ["]", "BracketRight", 221, "]"],
  BACKSLASH: ["\\", "Backslash", 220, "\\"],
  GRAVE: ["\u0060", "Backquote", 192, "\u0060"],
  MINUS: ["-", "Minus", 189, "-"],
  EQUALS: ["=", "Equal", 187, "="],
  PLUS: ["+", "NumpadAdd", 107, "+"],
};

function parseKeyCombo(combo) {
  const tokens = combo.toUpperCase().split("+").map((token) => token.trim()).filter(Boolean);
  let modifiers = 0;
  let main = null;
  for (const token of tokens) {
    if (token === "CTRL" || token === "CONTROL") modifiers |= 2;
    else if (token === "ALT") modifiers |= 1;
    else if (token === "SHIFT") modifiers |= 8;
    else if (token === "META" || token === "WIN" || token === "CMD" || token === "COMMAND") modifiers |= 4;
    else {
      if (main) throw new Error("按键组合只能包含一个主键");
      main = token;
    }
  }
  if (!main) throw new Error("缺少主键");
  const hasCommand = (modifiers & 7) !== 0;
  if (main.length === 1) {
    if (/[A-Z]/.test(main)) {
      const lower = main.toLowerCase();
      return { modifiers, key: lower, code: "Key" + main, vk: main.charCodeAt(0), text: hasCommand ? null : lower };
    }
    if (/[0-9]/.test(main)) {
      return { modifiers, key: main, code: "Digit" + main, vk: main.charCodeAt(0), text: hasCommand ? null : main };
    }
  }
  const functionMatch = /^F([1-9]|1[0-2])$/.exec(main);
  if (functionMatch) {
    const number = Number(functionMatch[1]);
    return { modifiers, key: "F" + number, code: "F" + number, vk: 111 + number, text: null };
  }
  if (KEY_DEFS[main]) {
    const [key, code, vk, text] = KEY_DEFS[main];
    return { modifiers, key, code, vk, text: hasCommand ? null : text };
  }
  throw new Error("不支持的按键：" + main);
}

async function executeCommand(action, args) {
  switch (action) {
    case "status": {
      const tabs = await chrome.tabs.query({});
      return { ok: true, available: true, mode: "extension", tabCount: tabs.length };
    }
    case "tabs": {
      const tabs = await chrome.tabs.query({});
      return { ok: true, tabs: tabs.map((tab) => ({ id: String(tab.id), title: tab.title || "", url: tab.url || "" })) };
    }
    case "open": {
      const url = assertUrl(String(args.url || ""));
      const tab = await chrome.tabs.create({ url });
      return { ok: true, id: String(tab.id), target: { id: String(tab.id), url: tab.url || url, title: tab.title || "" } };
    }
    case "activate": {
      const tab = await resolveTab(args.id);
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
      return { ok: true, id: String(tab.id) };
    }
    case "close": {
      const tab = await resolveTab(args.id);
      await chrome.tabs.remove(tab.id);
      return { ok: true, id: String(tab.id) };
    }
    case "navigate": {
      const tab = await resolveTab(args.id);
      const url = assertUrl(String(args.url || ""));
      await chrome.tabs.update(tab.id, { url });
      return { ok: true, id: String(tab.id), result: { url } };
    }
    case "reload": {
      const tab = await resolveTab(args.id);
      await chrome.tabs.reload(tab.id);
      return { ok: true, id: String(tab.id) };
    }
    case "back": {
      const tab = await resolveTab(args.id);
      await chrome.tabs.goBack(tab.id);
      return { ok: true, id: String(tab.id) };
    }
    case "screenshot": {
      const tab = await resolveTab(args.id);
      await chrome.tabs.update(tab.id, { active: true });
      if (tab.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
      return { ok: true, id: String(tab.id), dataUrl };
    }
    case "evaluate": {
      const tab = await resolveTab(args.id);
      const expression = String(args.expression || "");
      if (!expression) throw new Error("evaluate 需要 expression");
      const result = await withDebugger(tab.id, (target) =>
        sendDebugger(target, "Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }),
      );
      return {
        ok: !result.exceptionDetails,
        id: String(tab.id),
        value: result.result ? result.result.value : null,
        description: result.result ? result.result.description : null,
        exceptionDetails: result.exceptionDetails || null,
      };
    }
    case "click": {
      const tab = await resolveTab(args.id);
      const x = Number(args.x);
      const y = Number(args.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("click 需要整数 x / y");
      const button = args.button === "right" ? "right" : args.button === "middle" ? "middle" : "left";
      const count = Math.max(1, Math.min(3, Number(args.count) || 1));
      await withDebugger(tab.id, async (target) => {
        await sendDebugger(target, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        for (let index = 0; index < count; index += 1) {
          await sendDebugger(target, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, clickCount: 1 });
          await sendDebugger(target, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, clickCount: 1 });
        }
      });
      return { ok: true, id: String(tab.id), x, y, button };
    }
    case "type": {
      const tab = await resolveTab(args.id);
      const text = String(args.text || "");
      await withDebugger(tab.id, (target) => sendDebugger(target, "Input.insertText", { text }));
      return { ok: true, id: String(tab.id), typedChars: text.length };
    }
    case "key": {
      const tab = await resolveTab(args.id);
      const combo = String(args.keys || "").trim();
      if (!combo) throw new Error("key 需要非空 keys");
      const { modifiers, key, code, vk, text } = parseKeyCombo(combo);
      await withDebugger(tab.id, async (target) => {
        const down = { type: "keyDown", modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
        if (text !== null && text !== undefined) down.text = text;
        await sendDebugger(target, "Input.dispatchKeyEvent", down);
        await sendDebugger(target, "Input.dispatchKeyEvent", {
          type: "keyUp", modifiers, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk,
        });
      });
      return { ok: true, id: String(tab.id), keys: combo };
    }
    default:
      throw new Error("未知的浏览器桥接操作：" + action);
  }
}
