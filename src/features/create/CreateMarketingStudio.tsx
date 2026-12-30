import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { CanvasSelect } from "../../components/CanvasSelect";
import { ErrorAlert } from "../../components/ErrorAlert";
import { Icon } from "../../components/Icon";
import { useEscapeHandler } from "../../components/escapeArbiter";
import { backendErrorMessage, type GenerationOperation, type MediaLibraryKind } from "../../lib/backend";
import { isSeedance25VideoModel, isWan30VideoModel, modelParameterCapabilities, parameterValueIssue, type ModelParameterCapability, type ModelParameterValue } from "../../lib/modelCapabilities";
import { CreateRecordList } from "./CreateRecordList";
import { CreateReferenceImage } from "./CreateReferenceImage";
import { readToolGenerationHistoryIds, ToolEditor } from "./CreateToolsPanel";
import { MarketingDialog } from "./CreateMarketingDialog";
import { CreateMarketingHistory, MarketingHistoryThumbnails, useMarketingHistory } from "./CreateMarketingHistory";
import { CreateConversationCanvas } from "./createConversations";
import { isCreateSeedream55 } from "./createSeedream55";
import { templatesForTool, type ToolTemplate } from "./createToolTemplateCatalog";
import { CREATE_TOOLS, type CreateTool } from "./createTools";
import { mergeParameterValues } from "./createModel";
import { useCreateSession, type CreateRecord, type CreateReference } from "./useCreateSession";
import { readSeedreamSubjects } from "./CreateSeedreamSubjects";
import { freezeToolTemplate } from "./createToolFiles";
import roleCatalog from "./marketingRoleCatalog.json";
import roleFacets from "./marketingRoleFacets.json";
import {
  loadMarketingRoleVoices, marketingRoleKey, MarketingRoleVoice, saveMarketingRoleVoices, type MarketingRoleReference,
} from "./CreateMarketingRoleVoice";
import {
  MARKETING_SKILLS, MARKETING_STUDIO_ID, MARKETING_VIDEO_TEMPLATES, TEMPLATE_SLOT_LABELS,
  marketingTemplateModels, marketingTemplateVideo, runMarketingAgent, startMarketingMedia, templateEditParameters,
  type AgentOutput, type MarketingVideoTemplate, type TemplateSlot,
} from "./marketingGeneration";
import "./CreateMarketingStudio.css";
import { emptyRecordFilter } from "./createPageModel";

const VIDEO = templatesForTool("product_poster", "video", "创意复刻");
const PHOTO = templatesForTool("product_photography", "video", "创意复刻");
const IMAGE = templatesForTool("product_poster", "image", "创意复刻");
const AD = templatesForTool("ad_poster_remake", "image", "创意复刻");

function pickStyle(name: string, source: ToolTemplate | undefined, instruction?: string): ToolTemplate {
  return { ...source, name, instruction: instruction ?? source?.instruction ?? name };
}

const VIDEO_STYLES = [
  pickStyle("口播推荐种草视频", VIDEO[0]),
  pickStyle("图片一键转动态", VIDEO[1], "保持原图构图，让主体和环境自然运动。"),
  pickStyle("产品360度展示视频", PHOTO[0]),
  pickStyle("产品细节展示视频", PHOTO[1]),
  pickStyle("原料环绕产品", PHOTO[13], "用原料环绕商品，保留主体轮廓与材质。"),
  pickStyle("商品拆盒展示", PHOTO[8], "清楚展示开盒、取出和查看商品的过程。"),
  pickStyle("制作过程广告", PHOTO[10], "按顺序展示商品的制作过程和成品细节。"),
  pickStyle("产品场景切换", PHOTO[3], "保持商品动作和构图，切换不同使用场景。"),
];
const IMAGE_STYLES = [...templatesForTool("product_photography", "image", "创意复刻"), ...IMAGE];
const caseCover = (number: number) =>
  `/create-marketing/case-${String(number).padStart(2, "0")}.webp`;
const CASES = [
  ["娃娃机好物秀", 1], ["香水特写广告", 2], ["鲜果环绕大片", 2], ["云层大广角创意视频", 3],
  ["双人说唱", 1], ["沙尘凹陷产品浮出创意", 3], ["复古星芒拼贴", 4], ["看台运动大片", 4],
  ["夏日手持街拍", 4], ["饮品展示广告", 2], ["产品场景切换", 2], ["窗边暖光静物", 4],
  ["撞色瓷砖海报", 4], ["慢镜头旋转广告", 3], ["蜘蛛侠运镜", 3], ["随身好物入包", 1],
  ["多场景分镜广告", 3],
] as const;
const HERO = [1, 2, 3, 4, 5];
const showcaseAsset = (name: string) => `/create-marketing/showcase/${name}.webp`;
const PRIMARY_PARAMETERS = new Set(["ratio", "aspect_ratio", "aspectRatio", "size", "resolution", "output_resolution", "video_resolution",
  "duration", "duration_seconds", "seconds", "n"]);
const TOOL_IDS = ["video_recreate", "product_replacement", "product_photography", "product_poster", "image_multi_size",
  "video_multi_size", "image_translation", "ad_poster_remake", "outfit_swap", "image_remake"];
const TOOLS = TOOL_IDS.flatMap(id => CREATE_TOOLS.find(tool => tool.id === id) ?? []);
const WORKBENCH_TOOLS = TOOLS.slice(0, 4);
const SCENE_TEMPLATES: readonly ToolTemplate[] = [2, 12, 16].map(index => ({
  id: `marketing-scene-${index}`, name: CASES[index - 1]![0], cover: caseCover(index), reference: caseCover(index),
}));
const CATEGORIES = ["全部", "社媒营销", "商品展示", "创意广告", "营销海报"] as const;
const GALLERY = [
  { category: "社媒营销", mode: "video", items: VIDEO.slice(0, 4) },
  { category: "商品展示", mode: "video", items: PHOTO },
  { category: "创意广告", mode: "video", items: VIDEO.slice(4) },
  { category: "营销海报", mode: "image", items: [...IMAGE, ...AD] },
] as const;
const MODES = [
  { value: "video", label: "视频生成" }, { value: "image", label: "图片生成" }, { value: "agent", label: "Agent 模式" },
] as const;
type Mode = typeof MODES[number]["value"];
type Slot = TemplateSlot | "reference";
type Library = Record<"product" | "character", CreateReference[]>;
type GalleryExample = { item: ToolTemplate; mode: "image" | "video"; videoTemplate?: MarketingVideoTemplate };
const MEDIA_KINDS = ["image", "video", "audio"] as const;
const SLOTS = { ...TEMPLATE_SLOT_LABELS, reference: "参考内容" } as const;
const LIBRARY_KEY = "create-marketing-local-library";
const FAVORITES_KEY = "create-marketing-role-favorites";
const ROLE_FACETS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = roleFacets;
const AGENT_OUTPUTS = [{ value: "auto", label: "自动选择" }, { value: "image", label: "图片" }, { value: "video", label: "视频" }];
const roleImage = (file: string) => `/create-marketing/roles/${file}`;
const EXTENSIONS = {
  image: ["png", "jpg", "jpeg", "webp", "bmp"],
  video: ["mp4", "mov", "webm", "mkv"],
  audio: ["wav", "mp3", "m4a", "aac", "ogg", "flac"],
} as const;

function savedLibrary(): Library {
  try {
    const data = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? "{}") as Partial<Library> | null;
    const list = (slot: keyof Library) => {
      const values = data?.[slot];
      return Array.isArray(values) ? values.filter(item => item && typeof item.name === "string"
        && item.mediaType === "image" && ["local_file", "asset", "local_base64_asset"].includes(item.kind)) : [];
    };
    return { product: list("product"), character: list("character") };
  } catch { return { product: [], character: [] }; }
}

function loadRoleFavorites(): string[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(data) ? data.filter(item => typeof item === "string") : [];
  } catch { return []; }
}

function MarketingRolePicker({ owned, onPick, onFiles, onAssets }: {
  owned: readonly CreateReference[];
  onPick: (role: MarketingRoleReference, stock: boolean) => void;
  onFiles: () => void;
  onAssets: () => void;
}) {
  const [tab, setTab] = useState<"catalog" | "favorites" | "mine">("catalog");
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<Record<string, readonly string[]>>({});
  const [openFacet, setOpenFacet] = useState("");
  const filterBar = useRef<HTMLDivElement>(null);
  const [favorites, setFavorites] = useState(loadRoleFavorites);
  const [pending, setPending] = useState(false);
  const [issue, setIssue] = useState("");
  const locking = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (!openFacet) return;
    const closeOutside = (event: PointerEvent) => {
      if (!filterBar.current?.contains(event.target as Node)) setOpenFacet("");
    };
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, [openFacet]);
  const stock = roleCatalog.filter(role => role.name.includes(query.trim()) &&
    (tab !== "favorites" || favorites.includes(role.id)) && Object.entries(filters).every(([facet, selected]) =>
      !selected.length || selected.some(label => ROLE_FACETS[facet]?.[label]?.includes(role.id))));
  const visibleOwned = owned.filter(item => item.name.includes(query.trim()));
  function toggle(id: string) {
    const next = favorites.includes(id) ? favorites.filter(item => item !== id) : [...favorites, id];
    setFavorites(next);
    try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(next)); } catch { /* 当前会话仍可收藏。 */ }
  }
  async function selectStock(role: typeof roleCatalog[number]) {
    if (locking.current) return;
    locking.current = true;
    setPending(true);
    setIssue("");
    try {
      const reference = await freezeToolTemplate(roleImage(role.image), role.name);
      if (mounted.current) onPick({ ...reference, marketingRoleId: role.id }, true);
    } catch (error) {
      setIssue(backendErrorMessage(error));
    } finally {
      locking.current = false;
      setPending(false);
    }
  }
  return <>
    <div className="marketing-tabs" aria-label="角色来源">
      {([["catalog", "角色库"], ["favorites", "我的收藏"], ["mine", "我的角色"]] as const).map(([key, label]) =>
        <button key={key} type="button" aria-pressed={tab === key} disabled={pending} onClick={() => setTab(key)}>{label}</button>)}
    </div>
    <input className="marketing-role-search" aria-label="搜索角色" placeholder="搜索角色" value={query}
      onChange={event => setQuery(event.target.value)} />
    {tab !== "mine" && <div ref={filterBar} className="marketing-role-filters" aria-label="角色属性筛选"
      onKeyDown={event => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing || !openFacet) return;
        event.preventDefault();
        filterBar.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus();
        setOpenFacet("");
      }}>
      {Object.entries(ROLE_FACETS).map(([facet, options]) => {
        const selected = filters[facet] ?? [];
        return <div key={facet} className="marketing-role-filters__facet">
          <button type="button" aria-expanded={openFacet === facet}
            onClick={() => setOpenFacet(previous => previous === facet ? "" : facet)}>
            {facet}{selected.length ? ` · ${selected.length}` : ""}<span aria-hidden="true">⌄</span>
          </button>
          {openFacet === facet && <div role="group" aria-label={facet}>
            {Object.keys(options).map(label => <label key={label}>
              <input type="checkbox" checked={selected.includes(label)} onChange={event => {
                const checked = event.currentTarget.checked;
                setFilters(previous => ({ ...previous, [facet]: checked ? [...selected, label] : selected.filter(item => item !== label) }));
              }} />{label}
            </label>)}
          </div>}
        </div>;
      })}
      {Object.values(filters).some(selected => selected.length > 0) &&
        <button type="button" onClick={() => { setFilters({}); setOpenFacet(""); }}>清空筛选</button>}
    </div>}
    {tab === "mine" ? <>
      <div className="marketing-dialog__actions">
        <button type="button" onClick={onFiles}>添加角色</button>
        <button type="button" onClick={onAssets}>从素材库选择</button>
      </div>
      {visibleOwned.length ? <div className="marketing-picker">{visibleOwned.map((item, index) =>
        <button type="button" key={`${item.name}-${index}`} onClick={() => onPick(item, false)}>
          <CreateReferenceImage reference={item} iconSize="sm" /><span>{item.name}</span>
        </button>)}</div> : <p>没有符合条件的角色。</p>}
    </> : stock.length ? <div className="marketing-picker">{stock.map(role => <article key={role.id} className="marketing-role">
      <button type="button" disabled={pending} onClick={() => void selectStock(role)}>
        <img src={roleImage(role.image)} alt="" loading="lazy" /><span>{role.name}</span>
      </button>
      <button className="marketing-role__favorite" type="button" aria-pressed={favorites.includes(role.id)}
        aria-label={`收藏${role.name}`} onClick={() => toggle(role.id)}>{favorites.includes(role.id) ? "★" : "☆"}</button>
    </article>)}</div> : <p>没有符合条件的角色。</p>}
    {pending && <p role="status">正在准备本地参考图…</p>}
    {issue && <p role="alert" className="marketing-error">{issue}</p>}
  </>;
}

function MarketingParameters({ capabilities, values, update }: {
  capabilities: readonly ModelParameterCapability[];
  values: Readonly<Record<string, ModelParameterValue>>;
  update: (key: string, value: ModelParameterValue) => void;
}) {
  return capabilities.map(cap => {
    const value = values[cap.key] ?? cap.defaultValue;
    if (cap.options.length) return <CanvasSelect key={cap.key} ariaLabel={cap.label} value={String(value)}
      menuTitle={cap.label} className="marketing-select"
      options={cap.options.map(option => ({ value: String(option.value), label: option.label }))}
      onChange={selected => {
        const option = cap.options.find(item => String(item.value) === selected);
        if (option) update(cap.key, option.value);
      }} />;
    if (cap.type === "boolean") return <label key={cap.key} className="marketing-value">
      <input type="checkbox" checked={value === true} onChange={event => update(cap.key, event.target.checked)} />{cap.label}
    </label>;
    if (cap.type === "number" || cap.type === "integer") return <label key={cap.key} className="marketing-value">
      {cap.label}<input type="number" aria-label={cap.label} min={cap.minimum} max={cap.maximum}
        step={cap.step ?? (cap.type === "integer" ? 1 : "any")} value={String(value)}
        onChange={event => { if (Number.isFinite(event.target.valueAsNumber)) update(cap.key, event.target.valueAsNumber); }} />
    </label>;
    return null;
  });
}

interface Props {
  drawerOpen: boolean;
  pickReferences: (kinds: readonly MediaLibraryKind[], limit: number, onPick: (items: readonly CreateReference[]) => void) => void;
  onOpenSettings: () => void;
}

export default function CreateMarketingStudio({ drawerOpen, pickReferences, onOpenSettings }: Props) {
  const conversationCanvasId = useContext(CreateConversationCanvas);
  const legacyHistory = useMemo(() => readToolGenerationHistoryIds(WORKBENCH_TOOLS, conversationCanvasId), [conversationCanvasId]);
  const session = useCreateSession(MARKETING_STUDIO_ID, MARKETING_STUDIO_ID, legacyHistory);
  const marketingHistory = useMarketingHistory(session.records);
  const composerRecords = session.records.filter(record => record.sourceNodeId === MARKETING_STUDIO_ID);
  const [mode, setMode] = useState<Mode>("video");
  const [prompt, setPrompt] = useState("");
  const [style, setStyle] = useState<ToolTemplate | undefined>(VIDEO_STYLES[0]);
  const [product, setProduct] = useState<CreateReference | null>(null);
  const [character, setCharacter] = useState<MarketingRoleReference | null>(null);
  const [roleVoices, setRoleVoices] = useState(loadMarketingRoleVoices);
  const [voiceRole, setVoiceRole] = useState<MarketingRoleReference | null>(null);
  const [references, setReferences] = useState<readonly CreateReference[]>([]);
  const [library, setLibrary] = useState(savedLibrary);
  const [importedRoles, setImportedRoles] = useState<readonly CreateReference[]>([]);
  const [selector, setSelector] = useState<Slot | "style" | null>(null);
  const [selectorScope, setSelectorScope] = useState<"composer" | "template">("composer");
  const [modelId, setModelId] = useState("");
  const [chosen, setChosen] = useState<Record<string, ModelParameterValue>>({});
  const [imageCount, setImageCount] = useState(4);
  const [skill, setSkill] = useState("");
  const [agentOutput, setAgentOutput] = useState<AgentOutput>("auto");
  const [agentMaximum, setAgentMaximum] = useState(1);
  const [agentStage, setAgentStage] = useState("");
  const agentRun = useRef<AbortController | null>(null);
  const [activeTool, setActiveTool] = useState<CreateTool | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const activeToolTrigger = useRef<HTMLButtonElement | null>(null);
  const historyBack = useRef<HTMLButtonElement>(null);
  const [example, setExample] = useState<GalleryExample | null>(null);
  const [templateInputs, setTemplateInputs] = useState<Partial<Record<TemplateSlot, MarketingRoleReference>>>({});
  const [templateError, setTemplateError] = useState("");
  const [templateModelId, setTemplateModelId] = useState("");
  const [templatePending, setTemplatePending] = useState(false);
  const templateLock = useRef(false);
  const [hero, setHero] = useState(HERO.length - 1);
  const [category, setCategory] = useState<typeof CATEGORIES[number]>("全部");
  const [limit, setLimit] = useState(17);
  const [formError, setFormError] = useState("");
  const [history, setHistory] = useState(false);
  const tools = useRef<HTMLDivElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const historyRef = useRef<HTMLElement>(null);
  const characterVoice = mode === "video" && character ? roleVoices[marketingRoleKey(character)] : undefined;
  const inputs = mode === "agent" ? references : [
    ...(product ? [product] : []), ...(character ? [character] : []), ...(characterVoice ? [characterVoice] : []), ...references,
  ];
  const operation: GenerationOperation = mode === "agent" ? "text_generation" : mode === "video" ? "video_generation"
    : inputs.length ? "image_to_image" : "text_to_image";
  const models = session.models.filter(item => item.operations.includes(operation));
  const model = models.find(item => item.modelDefinitionId === modelId)
    ?? models.find(item => mode === "video" ? isSeedance25VideoModel(item.remoteModelId)
      : mode === "image" && isCreateSeedream55(item.remoteModelId))
    ?? models[0];
  const capabilities = model ? modelParameterCapabilities(model.operationSchema, operation, model.remoteModelId)
    .filter(cap => !cap.requiresNoMedia || inputs.length === 0) : [];
  const primaryParameters = capabilities.filter(cap => PRIMARY_PARAMETERS.has(cap.key));
  const advancedParameters = capabilities.filter(cap => !PRIMARY_PARAMETERS.has(cap.key));
  const parameters = mergeParameterValues(capabilities, chosen);
  const separateImages = mode === "image" && !capabilities.some(cap => cap.key === "n");
  const parameterIssue = capabilities.map(cap => parameterValueIssue(cap, parameters[cap.key] ?? cap.defaultValue))
    .find(Boolean);
  const canGenerate = mode === "image" && style ? Boolean(product) : Boolean(prompt.trim() || inputs.length);
  const available: GalleryExample[] = [...CASES.flatMap(([name, group], index) => {
    if (category !== "全部" && category !== CATEGORIES[group]) return [];
    const videoTemplate = MARKETING_VIDEO_TEMPLATES.find(entry => entry.index === index + 1);
    return [{
      item: { name, cover: caseCover(index + 1) }, mode: videoTemplate ? "video" as const : "image" as const,
      ...(videoTemplate ? { videoTemplate } : {}),
    }];
  }), ...GALLERY.flatMap(group => category === "全部" || category === group.category
    ? group.items.filter(item => item.cover).map(item => ({ item, mode: group.mode })) : [])];
  const styles = mode === "image" ? IMAGE_STYLES : VIDEO_STYLES;
  const videoTemplate = example?.videoTemplate;
  const templateModels = videoTemplate ? marketingTemplateModels(session.models) : [];
  const templateModel = templateModels.find(item => item.modelDefinitionId === templateModelId)
    ?? templateModels.find(item => isWan30VideoModel(item.remoteModelId))
    ?? templateModels[0];

  useEffect(() => () => agentRun.current?.abort(), []);

  function closeWorkspace() {
    setActiveTool(null);
    setHistoryOpen(false);
    requestAnimationFrame(() => activeToolTrigger.current?.focus({ preventScroll: true }));
  }

  useEscapeHandler({ canHandle: () => historyOpen && !drawerOpen, handle: closeWorkspace }, historyOpen);

  const historyGallery = <CreateMarketingHistory records={marketingHistory} cancelError={session.cancelError}
    onCancel={taskId => void session.cancel(taskId)} />;

  function chooseSlot(slot: Slot, scope: "composer" | "template") {
    setSelectorScope(scope);
    setSelector(slot);
    if (slot === "character" || slot === "character2") {
      void readSeedreamSubjects().then(subjects => {
        setImportedRoles(subjects.flatMap(subject => {
          const reference = subject.references.find(item => item.mediaType === "image");
          return reference && subject.category === "角色" ? [{ ...reference, name: subject.name, marketingRoleId: subject.id }] : [];
        }));
      }).catch(() => setImportedRoles([]));
    }
  }

  function changeMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    setModelId("");
    setChosen({});
    setStyle(next === "image" ? IMAGE_STYLES.find(item => item.name === "产品使用场景图") ?? IMAGE_STYLES[0]
      : next === "video" ? VIDEO_STYLES[0] : undefined);
    setFormError("");
  }

  function addItems(slot: Slot, items: readonly MarketingRoleReference[], scope = "composer", stock = false) {
    if (!items.length) return;
    setFormError("");
    if (slot === "reference") {
      setReferences(previous => {
        const all = [...previous];
        for (const ref of items) if (!all.some(existing => sameReference(ref, existing))) all.push(ref);
        return all.slice(0, 12);
      });
      return;
    }
    const item = items[0]!;
    if (scope === "template") {
      setTemplateError("");
      setTemplateInputs(previous => ({ ...previous, [slot]: item }));
    } else if (slot === "product") setProduct(item);
    else setCharacter(item);
    if (stock) return;
    const librarySlot = slot === "product" ? "product" : "character";
    setLibrary(previous => {
      if (previous[librarySlot].some(existing => sameReference(existing, item))) return previous;
      return { ...previous, [librarySlot]: [item, ...previous[librarySlot]].slice(0, 60) };
    });
  }

  useEffect(() => {
    try { localStorage.setItem(LIBRARY_KEY, JSON.stringify(library)); } catch { /* 会话内仍可选用。 */ }
  }, [library]);

  function bindRoleVoice(voice: CreateReference | undefined) {
    if (!voiceRole) return;
    const next = loadMarketingRoleVoices();
    const key = marketingRoleKey(voiceRole);
    if (voice) next[key] = voice;
    else delete next[key];
    try {
      saveMarketingRoleVoices(next);
      setRoleVoices(next);
      setVoiceRole(null);
    } catch (error) {
      setVoiceRole(null);
      setFormError(backendErrorMessage(error));
    }
  }

  function pickAssets(slot: Slot) {
    setSelector(null);
    const kinds = slot === "reference" && mode !== "image" ? MEDIA_KINDS : ["image"] as const;
    const count = slot === "reference" ? 12 - references.length : 1;
    if (count > 0) pickReferences(kinds, count, items => addItems(slot, items, selectorScope));
  }

  async function pickFiles(slot: Slot) {
    try {
      const kinds = slot === "reference" && mode !== "image" ? MEDIA_KINDS : ["image"] as const;
      const result = await open({ multiple: slot === "reference",
        filters: [{ name: SLOTS[slot], extensions: kinds.flatMap(kind => EXTENSIONS[kind]) }] });
      if (!result) return;
      const items = (Array.isArray(result) ? result : [result]).flatMap(path => {
        const extension = path.split(".").at(-1)?.toLowerCase();
        const kind = kinds.find(value => EXTENSIONS[value].some(allowed => allowed === extension));
        return kind ? [{ kind: "local_file", path, name: path.split(/[\\/]/).at(-1) ?? path, mediaType: kind } as const] : [];
      });
      addItems(slot, items, selectorScope);
      setSelector(null);
    } catch (error) {
      setSelector(null);
      setFormError(backendErrorMessage(error));
    }
  }

  async function submit() {
    if (!model || parameterIssue || !canGenerate || session.submitting || agentRun.current) return;
    if (mode === "image" && inputs.some(item => item.mediaType !== "image")) {
      setFormError("图片生成仅支持图片参考，请移除视频或音频。");
      return;
    }
    setFormError("");
    setHistory(true);
    if (mode === "agent") {
      const controller = new AbortController();
      agentRun.current = controller;
      try {
        await runMarketingAgent({ planner: model, models: session.models, prompt: prompt.trim(), references: inputs,
          skill, output: agentOutput, maximum: agentMaximum, signal: controller.signal,
          onStage: setAgentStage, onReceipt: session.refresh });
        setAgentStage("广告任务已提交，结果将显示在生成记录中。");
      } catch (error) {
        setAgentStage(controller.signal.aborted ? "已停止编排，已提交的任务仍可在生成记录中管理。" : "");
        if (!controller.signal.aborted) setFormError(backendErrorMessage(error));
      } finally {
        agentRun.current = null;
      }
      return;
    }
    const text = [style?.instruction && `营销风格：${style.instruction}`,
        product && "第一张参考图是商品，完整保留它的形状、材质与标志。",
        character && `第${product ? "二" : "一"}张参考图是角色，保留角色外观。`,
        characterVoice && `角色 @图片${product ? 2 : 1} 讲话时使用 @音频1 的音色。保持用户要求的台词和时序。`,
        prompt.trim() || "根据提供的素材制作营销内容。"].filter(Boolean).join("\n");
    await session.submit({ operation, model, prompt: text, references: inputs, parameters,
      ...(separateImages ? { independentImageCount: imageCount } : {}) });
    historyRef.current?.scrollIntoView({ block: "start" });
  }

  function edit(record: CreateRecord) {
    changeMode(record.operation === "video_generation" || record.operation === "text_generation" ? "video" : "image");
    setStyle(undefined);
    setProduct(null);
    setCharacter(null);
    setModelId(record.modelDefinitionId);
    setPrompt(record.textOutput ?? record.prompt);
    setReferences(record.references);
    setChosen({ ...record.parameters });
    setImageCount(1);
    promptField.current?.focus();
  }

  function regenerate(record: CreateRecord) {
    const original = session.models.find(item => item.modelDefinitionId === record.modelDefinitionId
      && item.operations.includes(record.operation));
    if (!original) { setFormError("原模型已不可用。请编辑记录并选择其他模型。"); return; }
    setFormError("");
    void session.submit({ operation: record.operation, model: original, prompt: record.prompt,
      references: record.references, parameters: record.parameters });
  }

  function useExample(value: GalleryExample) {
    changeMode(value.mode);
    setStyle(value.item);
    setPrompt(value.item.instruction ?? value.item.name);
    setExample(null);
    promptField.current?.focus();
  }

  function openExample(value: GalleryExample) {
    setTemplateInputs({});
    setTemplateError("");
    setExample(value);
  }

  async function submitTemplate() {
    if (!videoTemplate || !templateModel || templateLock.current) return;
    const parameters = templateEditParameters(templateModel);
    const wan = isWan30VideoModel(templateModel.remoteModelId);
    const replacements = videoTemplate.slots.flatMap(slot => {
      const item = templateInputs[slot];
      return item ? [{ slot, item }] : [];
    });
    if (!parameters || !replacements.length) return;
    templateLock.current = true;
    setTemplatePending(true);
    setTemplateError("");
    try {
      const original = await freezeToolTemplate(marketingTemplateVideo(videoTemplate), videoTemplate.name, true);
      const voices: CreateReference[] = [];
      const bindings = replacements.map(({ slot, item }, index) => {
        const image = `${wan ? "参考图" : "@图片"}${index + 1}`;
        const replacement = `${image} 用于替换${TEMPLATE_SLOT_LABELS[slot]}`;
        const voice = slot === "product" ? undefined : roleVoices[marketingRoleKey(item)];
        if (!voice) return replacement;
        const existing = voices.findIndex(item => sameReference(item, voice));
        const audioLabel = wan ? "参考音频" : "@音频";
        if (existing >= 0) return `${replacement}，该角色讲话时使用 ${audioLabel}${existing + 1} 的音色`;
        voices.push(voice);
        return `${replacement}，该角色讲话时使用 ${audioLabel}${voices.length} 的音色`;
      }).join("；");
      const instruction = [
        `编辑${wan ? "参考视频" : "@视频"}1，按《${videoTemplate.name}》原时间轴保留每一个镜头及切点。`,
        `${bindings}。`,
        replacements.some(({ slot }) => slot === "product") &&
          "从首帧到末帧保持同一件替换商品。商品的轮廓、比例、部件、颜色、材质和标志全部取自替换参考图。去掉原商品上替换图没有的部件，只沿用它在原片中的位置、朝向、动作和光照。",
        "保留原片的构图、运镜、节奏、背景和未指定的主体，声音与原节奏同步。",
      ].filter(Boolean).join("\n");
      await startMarketingMedia(templateModel, "video_generation", instruction,
        [original, ...replacements.map(entry => entry.item), ...voices], parameters, "edit");
      setExample(null);
      setHistory(true);
      await session.refresh();
      historyRef.current?.scrollIntoView({ block: "start" });
    } catch (error) {
      setTemplateError(backendErrorMessage(error));
    } finally {
      templateLock.current = false;
      setTemplatePending(false);
    }
  }

  return <main className="create-main marketing-studio">
    <div className="marketing-scroll" inert={activeTool !== null || historyOpen}>
      <div className="marketing-top">
        <button type="button" onClick={onOpenSettings}>供应商与模型</button>
      </div>
      <section className="marketing-welcome" aria-labelledby="marketing-heading">
        <div className="marketing-hero" aria-label="营销案例轮播">
          {[-2, -1, 0, 1, 2].map(offset => {
            const index = (hero + offset + HERO.length) % HERO.length;
            const item = HERO[index]!;
            const cover = showcaseAsset(`hero-${item}`);
            return offset === 0 ? <div className="marketing-hero__center" key="center" data-offset={offset}>
              <img src={cover} alt="营销案例" /></div>
              : <button type="button" className="marketing-hero__side" key={offset} onClick={() => setHero(index)}
                data-offset={offset} aria-label={offset === -1 ? "上一个" : offset === 1 ? "下一个" : `查看案例 ${index + 1}`}>
                <img src={cover} alt="" />
              </button>;
          })}
          <span className="marketing-hero__count">{hero + 1} / {HERO.length}</span>
        </div>
        <h1 id="marketing-heading">在营销工作室 轻松做爆款</h1>
      </section>
      <section className="marketing-compose" aria-label="生成">
        <div className="marketing-compose__main" data-agent={mode === "agent"}>
          {mode !== "agent" && <>
            <button type="button" className="marketing-slot marketing-slot--style" onClick={() => setSelector("style")}
              aria-label={`风格 · ${style?.name ?? "选择风格"}`}>
              {style?.cover && <img src={style.cover} alt="" />}<span>{style?.name ?? "风格"}</span>
            </button>
            {(["product", "character"] as const).map(slot => {
              const reference = slot === "product" ? product : character;
              return <div className="marketing-slot-wrap" key={slot}><button className="marketing-slot" type="button"
                onClick={() => chooseSlot(slot, "composer")} aria-label={SLOTS[slot]}>
                {reference ? <CreateReferenceImage reference={reference} iconSize="sm" /> : <span aria-hidden="true" className="marketing-slot__symbol">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                    {slot === "product" ? <path d="M2 4h3l2.5 11h12L22 7m-13 4 3 3 5-6M9 20h.01M18 20h.01" />
                      : <path d="M12 3a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM4 10l5 2h6l5-2M9 12l1 3-2 6m7-9-1 3 2 6M20 13v4m-2-2h4" />}
                  </svg>
                </span>}
                <span>{reference?.name ?? SLOTS[slot]}</span>
              </button>{reference && <button type="button" className="marketing-slot__clear" aria-label={`移除${SLOTS[slot]}`}
                onClick={() => slot === "product" ? setProduct(null) : setCharacter(null)}>×</button>}</div>;
            })}
          </>}
          <textarea ref={promptField} aria-label="提示词" value={prompt} onChange={event => setPrompt(event.target.value)}
            placeholder={mode === "agent" ? "请描述你的营销需求，例如想创作的物料类型、风格、投放场景等。"
              : mode === "image" ? "请描述你想创作的商品图片" : "请描述你想创作的营销视频"} />
          <button type="button" className="marketing-submit" onClick={() => void submit()}
            disabled={session.submitting || Boolean(agentRun.current) || !model || Boolean(parameterIssue) || !canGenerate}
            data-tooltip={mode === "image" && style && !product ? "请选择商品" : undefined}>
            {session.submitting || agentRun.current ? "提交中…" : "生成"}
          </button>
        </div>
        {references.length > 0 && <ul className="marketing-refs" aria-label="已添加的参考内容">
          {references.map((item, index) => <li key={`${item.name}-${index}`}>{item.name}
            <button type="button" aria-label={`移除${item.name}`} onClick={() => setReferences(previous => previous.filter((_, i) => i !== index))}>×</button></li>)}
        </ul>}
        <div className="marketing-controls">
          <CanvasSelect ariaLabel="创作类型" value={mode} options={MODES} className="marketing-select marketing-select--mode"
            menuTitle="创作类型" disabled={Boolean(agentRun.current)} onChange={value => changeMode(value as Mode)} />
          <button type="button" onClick={() => chooseSlot("reference", "composer")} disabled={references.length >= 12}>＋ 参考内容</button>
          {mode === "video" && character && <button type="button" onClick={() => setVoiceRole(character)}>
            {characterVoice ? `音色 · ${characterVoice.name}` : "角色音色"}
          </button>}
          {mode === "agent" && <>
            <CanvasSelect ariaLabel="技能" menuTitle="技能" className="marketing-select" value={skill}
              options={[{ value: "", label: "技能" }, ...MARKETING_SKILLS]} showOptionDescriptions searchable onChange={setSkill} />
            <CanvasSelect ariaLabel="生成偏好" menuTitle="产物类型" className="marketing-select" value={agentOutput}
              options={AGENT_OUTPUTS} onChange={value => setAgentOutput(value as AgentOutput)} />
            <CanvasSelect ariaLabel="最多生成" menuTitle="最多生成" className="marketing-select" value={String(agentMaximum)}
              options={[1, 2, 3, 4].map(value => ({ value: String(value), label: `最多 ${value} 项` }))}
              onChange={value => setAgentMaximum(Number(value))} />
          </>}
          {model ? <CanvasSelect ariaLabel={mode === "agent" ? "选择策划模型" : "选择模型"} value={model.modelDefinitionId} menuTitle="选择模型" className="marketing-select"
            options={models.map(item => ({ value: item.modelDefinitionId, label: item.displayName, description: item.providerName }))}
            showOptionDescriptions onChange={id => { setModelId(id); setChosen({}); }} />
            : <button type="button" onClick={onOpenSettings}>{session.modelsLoading ? "正在加载模型…" : "配置可用模型"}</button>}
          {separateImages && <CanvasSelect ariaLabel="选择生成数量" menuTitle="选择生成数量"
            className="marketing-select" value={String(imageCount)}
            options={[1, 2, 3, 4].map(count => ({ value: String(count), label: `${count} 张` }))}
            onChange={value => setImageCount(Number(value))} />}
          <MarketingParameters capabilities={primaryParameters} values={parameters}
            update={(key, value) => setChosen(prev => ({ ...prev, [key]: value }))} />
          {advancedParameters.length > 0 && <details className="marketing-advanced">
            <summary>更多参数</summary>
            <div className="marketing-advanced__options">
              <MarketingParameters capabilities={advancedParameters} values={parameters}
                update={(key, value) => setChosen(prev => ({ ...prev, [key]: value }))} />
            </div>
          </details>}
        </div>
        {mode === "agent" && agentStage && <div className="marketing-agent-status">
          <span role="status">{agentStage}</span>
          {!agentRun.current && history && <button type="button" onClick={() => historyRef.current?.scrollIntoView()}>查看生成记录</button>}
        </div>}
        {(formError || parameterIssue) && <p role="alert" className="marketing-error">{formError || parameterIssue}</p>}
        {Boolean(session.submitError) && <ErrorAlert error={session.submitError} />}
        {Boolean(session.modelsError) && <ErrorAlert error={session.modelsError} />}
      </section>
      <div className="marketing-tools-wrap">
        <button type="button" className="marketing-history-entry" onClick={event => {
          activeToolTrigger.current = event.currentTarget;
          setHistoryOpen(true);
          requestAnimationFrame(() => historyBack.current?.focus({ preventScroll: true }));
        }}>
          <span className="marketing-history-entry__title">生成历史<Icon name="caret-right" size="xs" /></span>
          <MarketingHistoryThumbnails records={marketingHistory} />
        </button>
        <div className="marketing-tools-track">
          <div className="marketing-tools" ref={tools} aria-label="营销工具">
          {TOOLS.map(tool => <button type="button" key={tool.id} data-tool={tool.id} onClick={event => {
            activeToolTrigger.current = event.currentTarget;
            setActiveTool(tool);
          }}
            style={{ backgroundImage: `linear-gradient(0deg, var(--marketing-card-shadow, #141414dc), transparent 76%), url("${showcaseAsset(tool.id)}")` }}>
            <img className="marketing-tools__icon" src={showcaseAsset(`${tool.id}-icon`)} alt="" />
            <strong>{tool.title}</strong><span>{tool.id === "video_recreate" ? "创意复刻，广告出彩"
              : tool.id === "product_replacement" ? "焕新商品形象" : tool.subtitle}</span>
          </button>)}
          </div>
          <button type="button" className="marketing-tools__next" aria-label="查看更多营销工具"
            onClick={() => { const row = tools.current; if (row) row.scrollTo({
              left: row.scrollLeft >= row.scrollWidth - row.clientWidth - 1 ? 0 : row.scrollLeft + row.clientWidth * .6,
              behavior: "auto" }); }}>›</button>
        </div>
      </div>
      <section className="marketing-gallery" aria-label="营销案例">
        <div className="marketing-tabs">{CATEGORIES.map(item => <button type="button" key={item} aria-pressed={category === item}
          onClick={() => { setCategory(item); setLimit(17); }}>{item}</button>)}</div>
        <div className="marketing-gallery__grid">{available.slice(0, limit).map((value, index) =>
          <button key={`${value.item.name}-${index}`} type="button" onClick={() => openExample(value)}>
            <img src={value.item.cover} alt="" loading="lazy" /><strong>{value.item.name}</strong>
          </button>)}</div>
        {available.length > limit && <button className="marketing-more" type="button" onClick={() => setLimit(previous => previous + 17)}>加载更多</button>}
      </section>
      {history && <section className="marketing-history" ref={historyRef} aria-label="生成记录">
        <h2>生成记录</h2>
        {composerRecords.length ? <CreateRecordList records={composerRecords} now={session.now} filter={emptyRecordFilter} search=""
          onRegenerate={regenerate} onEdit={edit} onUsePrompt={setPrompt} onCancel={record => void session.cancel(record.taskId)}
          onUseAsReference={result => {
            if (!result.finalPath || (result.mediaType !== "image" && result.mediaType !== "video" && result.mediaType !== "audio")) return;
            addItems("reference", [{ kind: "local_file", path: result.finalPath, name: result.finalPath.split(/[\\/]/).at(-1) ?? "生成结果", mediaType: result.mediaType }]);
            promptField.current?.focus();
          }} /> : <p>暂无营销生成记录</p>}
        {Boolean(session.cancelError) && <ErrorAlert error={session.cancelError} />}
      </section>}
    </div>
    {selector === "style" && <MarketingDialog title="选择风格" close={() => setSelector(null)}>
      <div className="marketing-picker">{styles.map((item, index) =>
        <button type="button" key={`${item.name}-${index}`} aria-pressed={item === style}
          onClick={() => { setStyle(item); setSelector(null); }}>
          {item.cover && <img src={item.cover} alt="" />}<span>{item.name}</span></button>)}</div>
    </MarketingDialog>}
    {example && videoTemplate && !drawerOpen && <MarketingDialog title="模板复刻" wide close={() => {
      if (!templateLock.current) setExample(null);
    }}>
      <div className="marketing-remake">
        <div>
          <div className="marketing-dialog__actions">
            <strong>{videoTemplate.name}</strong>
            <button type="button" disabled={templatePending} onClick={() => {
              const i = MARKETING_VIDEO_TEMPLATES.indexOf(videoTemplate);
              const next = MARKETING_VIDEO_TEMPLATES[(i + 1) % MARKETING_VIDEO_TEMPLATES.length];
              if (next) openExample({ item: { name: next.name, cover: caseCover(next.index) }, mode: "video", videoTemplate: next });
            }}>切换模板</button>
          </div>
          <div className="marketing-remake__slots">{videoTemplate.slots.map(slot => {
            const selected = templateInputs[slot];
            const label = slot === "character" && videoTemplate.slots.includes("character2") ? "角色 1" : SLOTS[slot];
            return <div key={slot} className="marketing-slot-wrap">
              <button type="button" className="marketing-slot" aria-label={`替换${label}`}
                disabled={templatePending} onClick={() => chooseSlot(slot, "template")}>
                {selected && <CreateReferenceImage reference={selected} iconSize="sm" />}
                <span>{selected?.name ?? `替换${label}`}</span>
              </button>
              {selected && <button type="button" className="marketing-slot__clear" aria-label={`移除${label}`}
                disabled={templatePending} onClick={() => setTemplateInputs(previous => {
                  const next = { ...previous };
                  delete next[slot];
                  return next;
                })}>×</button>}
              {selected && slot !== "product" && <button type="button" className="marketing-role-voice__slot"
                disabled={templatePending} aria-label={`${label}音色`} onClick={() => setVoiceRole(selected)}>
                {roleVoices[marketingRoleKey(selected)]?.name ?? "设置音色"}
              </button>}
            </div>;
          })}</div>
          <dl className="marketing-remake__specs">
            <div><dt>生成模型</dt><dd>{templateModels.length > 1 && templateModel ? <CanvasSelect
              ariaLabel="模板复刻模型" value={templateModel.modelDefinitionId} disabled={templatePending}
              options={templateModels.map(item => ({ value: item.modelDefinitionId, label: item.displayName, description: item.providerName }))}
              onChange={setTemplateModelId} /> : templateModel?.displayName ?? "未配置兼容模型"}</dd></div>
            <div><dt>画面比例</dt><dd>{videoTemplate.sourceRatio ?? videoTemplate.ratio}
              {videoTemplate.sourceRatio && <small> · 跟随原片</small>}</dd></div>
            <div><dt>分辨率</dt><dd>720P</dd></div>
            <div><dt>时长</dt><dd>{videoTemplate.seconds} 秒</dd></div>
          </dl>
          <div className="marketing-dialog__actions">
            <button type="button" disabled={!templateModel || templatePending || !Object.keys(templateInputs).length}
              onClick={() => void submitTemplate()}>{templatePending ? "提交中…" : "生成"}</button>
            {!templateModel && <button type="button" onClick={() => {
              setExample(null);
              onOpenSettings();
            }}>配置支持视频编辑的模型</button>}
          </div>
          {templateError && <p role="alert" className="marketing-error">{templateError}</p>}
        </div>
        <video key={videoTemplate.index} className="marketing-example" src={marketingTemplateVideo(videoTemplate)}
          poster={example.item.cover} aria-label={`${videoTemplate.name}原片`} controls playsInline preload="metadata" />
      </div>
    </MarketingDialog>}
    {voiceRole && <MarketingDialog title={`${voiceRole.name} · 角色音色`} close={() => setVoiceRole(null)}>
      <MarketingRoleVoice role={voiceRole} bound={roleVoices[marketingRoleKey(voiceRole)]} onConfirm={bindRoleVoice} />
    </MarketingDialog>}
    {example && !videoTemplate && <MarketingDialog title="模板复刻" close={() => setExample(null)}>
      {example.item.preview ? <video className="marketing-example" src={example.item.preview} poster={example.item.cover} controls playsInline />
        : <img className="marketing-example" src={example.item.cover} alt={example.item.name} />}
      <div className="marketing-dialog__actions"><strong>{example.item.name}</strong>
        <button type="button" onClick={() => useExample(example)}>使用同款</button></div>
    </MarketingDialog>}
    {selector && selector !== "style" && <MarketingDialog title={selector === "reference" ? "添加参考内容" : `选择${SLOTS[selector]}`}
      close={() => setSelector(null)}>
      {selector === "character" || selector === "character2" ? <MarketingRolePicker
        owned={[...library.character, ...importedRoles]}
        onPick={(item, stock) => { addItems(selector, [item], selectorScope, stock); setSelector(null); }}
        onFiles={() => void pickFiles(selector)} onAssets={() => pickAssets(selector)} /> : <>
        <div className="marketing-dialog__actions">
          <button type="button" onClick={() => void pickFiles(selector)}>本地上传</button>
          <button type="button" onClick={() => pickAssets(selector)}>从素材库选择</button>
        </div>
        {selector === "product" && <div className="marketing-picker">{library.product.map((item, index) =>
          <button type="button" key={`${item.name}-${index}`} onClick={() => {
            addItems(selector, [item], selectorScope);
            setSelector(null);
          }}><CreateReferenceImage reference={item} iconSize="sm" /><span>{item.name}</span></button>)}</div>}
      </>}
    </MarketingDialog>}
    {historyOpen && <section className="marketing-workbench marketing-workbench--history" aria-label="营销生成历史">
      <header className="marketing-workbench__bar">
        <button ref={historyBack} type="button" aria-label="返回营销工作室" className="marketing-workbench__back" onClick={closeWorkspace}>
          <Icon name="caret-left" size="sm" />营销工作室
        </button>
        <h1>生成历史</h1>
      </header>
      <div className="marketing-workbench__pane">{historyGallery}</div>
    </section>}
    {activeTool && <ToolEditor key={activeTool.id} tool={activeTool} initialSource={undefined}
      onClose={closeWorkspace} pickReferences={pickReferences} drawerOpen={drawerOpen}
      onOpenSettings={onOpenSettings} onRefresh={() => void session.refresh()}
      onUsePrompt={value => { setPrompt(value); setActiveTool(null); promptField.current?.focus(); }}
      workbench={WORKBENCH_TOOLS.includes(activeTool) ? {
        canvasId: MARKETING_STUDIO_ID, tools: WORKBENCH_TOOLS, history: historyGallery,
        ...(activeTool.id === "product_replacement" ? { extraTemplates: SCENE_TEMPLATES } : {}),
        onSelectTool: id => { const next = WORKBENCH_TOOLS.find(tool => tool.id === id); if (next) setActiveTool(next); },
        onOpenComposer: next => {
          if (mode !== next) changeMode(next);
          setActiveTool(null);
          requestAnimationFrame(() => promptField.current?.focus());
        },
      } : undefined} />}
  </main>;
}

function sameReference(left: CreateReference, right: CreateReference): boolean {
  return left.kind === right.kind && (left.assetId ? left.assetId === right.assetId : left.path === right.path);
}
