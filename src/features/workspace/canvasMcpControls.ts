import type { EditorArgs } from "./useCanvasMcpEditor";
import type { LocalBase64AssetRecord } from "../../lib/backend";

export interface ReferenceSlot {
  accepts: readonly string[];
  pathsOnly?: boolean;
  attach: (paths: readonly string[], assets: readonly LocalBase64AssetRecord[]) => Promise<unknown>;
}

// 绑定到实际的上传按钮。不同模型或输入槽各自保留类型、容量和连线校验。
const slots = new WeakMap<HTMLElement, ReferenceSlot>();
export function registerReferenceSlot(button: HTMLElement, slot: ReferenceSlot) {
  slots.set(button, slot);
  return () => { slots.delete(button); };
}

const selector = [
  "button", "textarea", "input", "select", "[contenteditable=true]", "[tabindex]",
  "[role=option]", "[role=menuitem]", "[role=menuitemcheckbox]", "[role=menuitemradio]", "[role=switch]",
  "[role=radio]", "[role=combobox]", "[role=treeitem]", "[draggable=true]", "summary",
  "[role=slider]", "[role=tab]", "[role=checkbox]", "[role=button]", "[data-tooltip]",
  "canvas", "video", "audio", ".react-flow__node", ".react-flow__handle", ".react-flow__pane",
].join(",");
const excluded = [
  ".tv-director__approval-card",
  "#global-settings-dialog", ".canvas-mcp-settings", ".desktop-tab-bar", "[data-canvas-tool=settings]",
  "[aria-controls=global-settings-dialog]", "[inert]", "[hidden]", "[aria-hidden=true]",
  "a[href]", "input[type=password]", "input[type=hidden]", "input[type=file]",
  "[autocomplete*=password]", "[autocomplete=one-time-code]", "[data-private]", "[data-sensitive]",
  "[name*=password i]", "[name*=secret i]", "[name*=apikey i]", "[name*=token i]",
].join(",");
const refs = new Map<string, { element: HTMLElement; fingerprint: string; canvasId: string; revision: number; expires: number }>();

export function resetControls() {
  refs.clear();
}

function visible(el: HTMLElement) {
  if (!el.isConnected || el.closest(excluded) || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const box = el.getBoundingClientRect();
  return box.width > 1 && box.height > 1;
}

function describe(el: HTMLElement) {
  const input = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  const label = el.ariaLabel || el.dataset["tooltip"] || el.title ||
    (input ? el.placeholder || el.labels?.[0]?.innerText : el.innerText) || el.dataset["id"] || el.classList[0] || "";
  const nodeKey = el.closest<HTMLElement>("[data-node-key]")?.dataset["nodeKey"]
    ?? el.closest<HTMLElement>(".react-flow__node")?.dataset["id"];
  const name = label.trim().replace(/\s+/g, " ").slice(0, 130);
  const menu = el.ariaHasPopup && el.ariaHasPopup !== "false";
  const navigation = menu || el.role === "tab" || /^(修改生成节点名称|生成设置|生成历史|生成参数|生成数量|打开创作Agent)$/.test(name);
  const box = el.getBoundingClientRect();
  const role = el.getAttribute("role") || (input ? el.type : el.isContentEditable ? "editor" : el.localName);
  return {
    role, name, nodeKey, disabled: el.matches(":disabled,[aria-disabled=true]") || undefined,
    accepts: slots.get(el)?.accepts,
    pathsOnly: slots.get(el)?.pathsOnly,
    focused: document.activeElement === el || undefined,
    state: el.ariaChecked ?? el.ariaPressed ?? el.ariaSelected ?? el.ariaExpanded ?? undefined,
    value: input && ["checkbox", "radio"].includes(el.type) ? (el as HTMLInputElement).checked :
      input || el instanceof HTMLSelectElement ? el.value.slice(0, 500) : undefined,
    box: [box.x, box.y, box.width, box.height].map(Math.round),
    options: el instanceof HTMLSelectElement ? [...el.options].slice(0, 100).map(o => ({ label: o.label, value: o.value, disabled: o.disabled })) : undefined,
    confirmCost: el.hasAttribute("data-canvas-generate") || (!navigation && /生成|提交|重试|重绘|翻译|识图|识别|去除|反推|扩写|优化|拉片|渲染|导出视频|发送|合成|配音|创作|执行|重跑|续写|超清|提升|分离|智能处理|开始运行|继续运行/.test(name)) || undefined,
    confirmed: (el.role !== "tab" && !slots.has(el) && /删除|清空|移除|导出|上传|下载|发布|覆盖|交付|取消任务|停止生成/.test(name)) || undefined,
  };
}

function fingerprint(el: HTMLElement, info: ReturnType<typeof describe>) {
  return JSON.stringify([info.role, info.name, info.nodeKey, info.value, info.state, info.accepts, info.pathsOnly, el.dataset["id"]]);
}

export function inspectControls(args: EditorArgs, canvasId: string, revision: number) {
  resetControls();
  const offset = args.offset ?? 0, limit = args.limit ?? 100;
  const query = args.query?.toLowerCase();
  const controls = [];
  let total = 0;
  const scope = crypto.randomUUID().slice(0, 12);
  for (const el of document.querySelectorAll<HTMLElement>(selector)) {
    if (!(el instanceof HTMLElement) || !visible(el)) continue;
    const info = describe(el);
    if (/密钥|API Key|AccessKey|SecretKey/i.test(info.name)) continue;
    if (args.nodeKey && info.nodeKey !== args.nodeKey) continue;
    if (query && !info.name.toLowerCase().includes(query)) continue;
    if (total++ < offset || controls.length === limit) continue;
    const ref = scope + "-" + total;
    refs.set(ref, { element: el, fingerprint: fingerprint(el, info), canvasId, revision, expires: Date.now() + 120000 });
    controls.push({ ref, ...info });
  }
  const notices = [...document.querySelectorAll<HTMLElement>('[role="alert"],[role="status"],[data-sonner-toast]')]
    .filter(visible).map(e => e.innerText.slice(0, 350)).filter(Boolean).slice(-12);
  return { total, controls, notices, nextOffset: total > offset + limit ? offset + limit : null };
}

function fill(el: HTMLElement, text: string) {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (!(el instanceof HTMLSelectElement) && (el.readOnly || ["checkbox", "radio", "button", "submit"].includes(el.type))) {
      throw new Error("该控件不能填入文本。");
    }
    if (el instanceof HTMLSelectElement && ![...el.options].some(o => o.value === text && !o.disabled)) throw new Error("选项不存在。");
    el.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  } else if (el.isContentEditable) {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    if (!document.execCommand(text ? "insertText" : "delete", false, text)) throw new Error("编辑器拒绝了输入。");
  } else throw new Error("请选择可编辑控件。");
}

export async function interact(args: EditorArgs, canvasId: string) {
  const saved = refs.get(args.ref ?? "");
  if (!saved || saved.canvasId !== canvasId || saved.revision !== args.expectedRevision ||
      saved.expires < Date.now() || !visible(saved.element)) {
    throw new Error("控件已过期或已变化，请重新调用 canvas_inspect。");
  }
  const el = saved.element;
  const info = describe(el);
  if (saved.fingerprint !== fingerprint(el, info)) throw new Error("控件已变化，请重新调用 canvas_inspect。");
  if (info.disabled) throw new Error("控件已禁用。");
  if (/全局设置|密钥|API Key|AccessKey|SecretKey/i.test(info.name)) throw new Error("插件不能操作全局设置或凭据。");
  const action = args.action;
  if (action !== "attach" && (args.paths || args.localAssets)) throw new Error("文件和素材 ID 仅适用于 attach。");
  const activating = ["click", "doubleClick", "key", "drag", "contextMenu"].includes(action ?? "");
  if (action === "doubleClick" && (info.confirmCost || info.confirmed)) throw new Error("此控件只能单次操作。");
  const submitKey = action === "key" && args.text === "Enter" && (args.ctrl || !!el.closest("form"));
  if (activating && (info.confirmCost || submitKey) && !args.confirmCost) {
    throw new Error("此操作可能提交收费任务，需要用户明确授权并传 confirmCost=true。");
  }
  if (activating && (info.confirmed || (action === "key" && ["Delete", "Backspace"].includes(args.text ?? ""))) && !args.confirmed) {
    throw new Error("请先确认操作并传 confirmed=true。");
  }
  resetControls();
  if (action === "scroll") {
    let parent: HTMLElement | null = el;
    while (parent && parent.scrollHeight <= parent.clientHeight && parent.scrollWidth <= parent.clientWidth) parent = parent.parentElement;
    if (!parent) throw new Error("找不到滚动区域。");
    parent.scrollBy({ left: args.x ?? 0, top: args.y ?? 0, behavior: "instant" });
    return { scrollTop: parent.scrollTop, scrollLeft: parent.scrollLeft };
  }
  if (!el.closest(".react-flow__viewport")) el.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
  const r = el.getBoundingClientRect();
  const x = r.left + (args.x ?? r.width / 2), y = r.top + (args.y ?? r.height / 2);
  const hit = document.elementFromPoint(x, y);
  if (!hit || !el.contains(hit)) {
    const blocker = hit?.closest<HTMLElement>("button,[role=dialog]")?.ariaLabel || hit?.classList[0] || hit?.localName || "视口外";
    throw new Error("控件被遮挡，请先处理弹层或调整视口。当前命中：" + blocker);
  }
  const mods = { ctrlKey: args.ctrl ?? false, shiftKey: args.shift ?? false, altKey: args.alt ?? false };
  const mouse = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, ...mods };
  const pointer = { ...mouse, pointerId: 1, pointerType: "mouse", isPrimary: true };
  switch (action) {
    case "attach": {
      const slot = slots.get(el);
      if (!slot) throw new Error("请选择带 accepts 的参考素材按钮。");
      if (!args.confirmed) throw new Error("请确认要引用的素材并传 confirmed=true。");
      const paths = args.paths ?? [];
      const assets = args.localAssets ?? [];
      if (slot.pathsOnly && assets.length) throw new Error("该控件只支持本地文件路径 paths。");
      if ((!!paths.length === !!assets.length) || paths.length > 15 ||
          paths.some(path => !/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(path))) {
        throw new Error("请选择一种来源：1 到 15 个本地文件绝对路径 paths 或已有 assetIds。");
      }
      return slot.attach(paths, assets);
    }
    case "fill":
      if (args.text == null) throw new Error("缺少 text。");
      fill(el, args.text);
      break;
    case "focus": el.focus(); break;
    case "blur": el.blur(); break;
    case "hover":
      el.dispatchEvent(new PointerEvent("pointerover", pointer));
      el.dispatchEvent(new MouseEvent("mouseover", mouse));
      el.dispatchEvent(new PointerEvent("pointermove", pointer));
      el.dispatchEvent(new MouseEvent("mousemove", mouse));
      break;
    case "contextMenu": el.dispatchEvent(new MouseEvent("contextmenu", { ...mouse, button: 2 })); break;
    case "key": {
      const key = args.text;
      if (!key || !/^(Enter|Escape|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|Tab|Delete|Backspace|PageUp|PageDown|[a-zA-Z0-9 +\-='.,])$/.test(key)) {
        throw new Error("不支持该键。");
      }
      el.focus();
      const code = /^[a-z]$/i.test(key) ? "Key" + key.toUpperCase() : key === " " ? "Space" : key;
      const init = { bubbles: true, cancelable: true, ...mods, key, code };
      const unhandled = el.dispatchEvent(new KeyboardEvent("keydown", init));
      if (unhandled && el.isConnected && el instanceof HTMLButtonElement && (key === "Enter" || key === " ") &&
          !mods.ctrlKey && !mods.altKey && !mods.shiftKey) el.click();
      el.dispatchEvent(new KeyboardEvent("keyup", init));
      break;
    }
    case "drag": {
      if (args.toX == null || args.toY == null) throw new Error("缺少拖放终点 toX/toY。");
      const endX = r.left + args.toX, endY = r.top + args.toY;
      el.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
      el.dispatchEvent(new MouseEvent("mousedown", { ...mouse, buttons: 1 }));
      for (let i = 1; i <= 12; i++) {
        const step = { ...pointer, buttons: 1, clientX: x + (endX - x) * i / 12, clientY: y + (endY - y) * i / 12 };
        el.dispatchEvent(new PointerEvent("pointermove", step));
        el.dispatchEvent(new MouseEvent("mousemove", step));
        await new Promise<void>(resolve => window.setTimeout(resolve, 12));
      }
      const end = { ...pointer, clientX: endX, clientY: endY };
      el.dispatchEvent(new PointerEvent("pointerup", end));
      el.dispatchEvent(new MouseEvent("mouseup", end));
      break;
    }
    case "click":
    case "doubleClick":
      el.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
      if (el.isConnected) el.dispatchEvent(new MouseEvent("mousedown", { ...mouse, buttons: 1 }));
      el.dispatchEvent(new PointerEvent("pointerup", pointer));
      el.dispatchEvent(new MouseEvent("mouseup", mouse));
      if (!el.isConnected) return { dispatched: true, name: info.name, phase: "pointer" };
      el.dispatchEvent(new MouseEvent("click", { ...mouse, detail: 1 }));
      if (action === "doubleClick" && el.isConnected) el.dispatchEvent(new MouseEvent("dblclick", { ...mouse, detail: 2 }));
      break;
    default: throw new Error("未知控件操作。");
  }
  return { dispatched: true, name: info.name };
}
