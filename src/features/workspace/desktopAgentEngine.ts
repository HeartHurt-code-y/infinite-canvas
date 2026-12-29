import * as v from "valibot";
import {
  backendErrorMessage,
  generalSettingsClient,
  getComputerUseSettings,
  isDesktopRuntime,
  toMediaSrc,
  type AuthorizedComputerApp,
} from "../../lib/backend";
import { invokeDesktop } from "../../lib/ipc";
import {
  readComfyUiBaseUrl,
  readConfiguredComfyUiBaseUrl,
  type DesktopPluginDetection,
  type HomeComposerPluginMention,
} from "../home/DesktopHomePluginCatalog";
import type { DirectorCanvasContext, DirectorMediaModel } from "./tvDirector";

export interface LocalDirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly relativePath: string;
  readonly isDir: boolean;
  readonly byteSize: number;
  readonly extension: string;
  readonly category: string;
}

export interface DirectoryListing {
  readonly rootPath: string;
  readonly totalFound: number;
  readonly truncated: boolean;
  readonly entries: readonly LocalDirectoryEntry[];
}

export interface LocalFileContent {
  readonly path: string;
  readonly fileName: string;
  readonly extension: string;
  readonly totalChars: number;
  readonly offsetChars: number;
  readonly truncated: boolean;
  readonly content: string;
}

export interface DownloadedInspirationImage {
  readonly title: string;
  readonly sourceUrl: string;
  readonly imageUrl: string;
  readonly localPath: string;
  readonly width: number;
  readonly height: number;
  readonly mimeType: string;
  readonly byteSize: number;
}

export interface InspirationImageSearchResult {
  readonly query: string;
  readonly provider: string;
  readonly outputDir: string;
  readonly totalCandidates: number;
  readonly images: readonly DownloadedInspirationImage[];
}

export interface ProbedMediaFile {
  readonly path: string;
  readonly fileName: string;
  readonly ok: boolean;
  readonly error?: string | null | undefined;
  readonly durationSec?: number | null | undefined;
  readonly width?: number | null | undefined;
  readonly height?: number | null | undefined;
  readonly fps?: number | null | undefined;
  readonly videoCodec?: string | null | undefined;
  readonly audioCodec?: string | null | undefined;
  readonly hasAudio: boolean;
  readonly bitrateKbps?: number | null | undefined;
  readonly byteSize?: number | null | undefined;
}

export interface FfmpegRunResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly outputDir: string;
  readonly resolvedArgs: readonly string[];
  readonly outputPaths: readonly string[];
  readonly probedOutputs: readonly ProbedMediaFile[];
  readonly stderrTail: string;
}

export interface LocalCommandResult {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

export interface DesktopAgentToolRecord {
  readonly id: string;
  readonly name: string;
  readonly label: string;
  readonly status: "running" | "complete" | "failed" | "awaiting_approval" | "rejected";
  readonly summary: string;
  readonly previewImages?: readonly {
    readonly localPath: string;
    readonly previewUrl: string;
    readonly title: string;
    readonly width: number;
    readonly height: number;
  }[];
  readonly outputPaths?: readonly string[];
  readonly commandText?: string;
  readonly folderPromptReason?: string;
}

export interface DesktopAgentApprovalRequest {
  readonly id: string;
  readonly kind: "command" | "external";
  readonly title: string;
  readonly commandDisplay: string;
  readonly reason: string;
  readonly cwd?: string;
}

export interface DesktopAgentToolCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

export interface DesktopAgentRoundPayload {
  readonly thought?: string;
  readonly toolCalls?: readonly DesktopAgentToolCall[];
  readonly importPaths?: readonly string[];
  readonly requestFolderReason?: string;
  readonly finalPlanRaw?: Record<string, unknown>;
}

const pluginDetectionSchema = v.object({
  selector: v.string(),
  available: v.boolean(),
  detail: v.string(),
  executablePath: v.optional(v.nullable(v.string())),
  version: v.optional(v.nullable(v.string())),
});

const directoryEntrySchema = v.object({
  name: v.string(),
  path: v.string(),
  relativePath: v.string(),
  isDir: v.boolean(),
  byteSize: v.number(),
  extension: v.string(),
  category: v.string(),
});

const directoryListingSchema = v.object({
  rootPath: v.string(),
  totalFound: v.number(),
  truncated: v.boolean(),
  entries: v.array(directoryEntrySchema),
});

const localFileContentSchema = v.object({
  path: v.string(),
  fileName: v.string(),
  extension: v.string(),
  totalChars: v.number(),
  offsetChars: v.number(),
  truncated: v.boolean(),
  content: v.string(),
});

const downloadedInspirationImageSchema = v.object({
  title: v.string(),
  sourceUrl: v.string(),
  imageUrl: v.string(),
  localPath: v.string(),
  width: v.number(),
  height: v.number(),
  mimeType: v.string(),
  byteSize: v.number(),
});

const inspirationImageSearchResultSchema = v.object({
  query: v.string(),
  provider: v.string(),
  outputDir: v.string(),
  totalCandidates: v.number(),
  images: v.array(downloadedInspirationImageSchema),
});

const probedMediaFileSchema = v.object({
  path: v.string(),
  fileName: v.string(),
  ok: v.boolean(),
  error: v.optional(v.nullable(v.string())),
  durationSec: v.optional(v.nullable(v.number())),
  width: v.optional(v.nullable(v.number())),
  height: v.optional(v.nullable(v.number())),
  fps: v.optional(v.nullable(v.number())),
  videoCodec: v.optional(v.nullable(v.string())),
  audioCodec: v.optional(v.nullable(v.string())),
  hasAudio: v.boolean(),
  bitrateKbps: v.optional(v.nullable(v.number())),
  byteSize: v.optional(v.nullable(v.number())),
});

const ffmpegRunResultSchema = v.object({
  ok: v.boolean(),
  exitCode: v.number(),
  outputDir: v.string(),
  resolvedArgs: v.array(v.string()),
  outputPaths: v.array(v.string()),
  probedOutputs: v.array(probedMediaFileSchema),
  stderrTail: v.string(),
});

const localCommandResultSchema = v.object({
  ok: v.boolean(),
  exitCode: v.number(),
  stdout: v.string(),
  stderr: v.string(),
  timedOut: v.boolean(),
});

export type ComfyUiAction =
  | { readonly action: "status" }
  | { readonly action: "queueState" }
  | { readonly action: "objectInfo"; readonly nodeClass?: string }
  | { readonly action: "submitPrompt"; readonly workflow: Record<string, unknown>; readonly clientId?: string }
  | { readonly action: "history"; readonly promptId?: string }
  | { readonly action: "interrupt" }
  | { readonly action: "downloadOutput"; readonly filename: string; readonly subfolder?: string; readonly fileType?: "output" | "input" | "temp" };

export async function detectDesktopPlugins(comfyuiUrl?: string): Promise<readonly DesktopPluginDetection[]> {
  if (!isDesktopRuntime()) return [];
  const resolved = (comfyuiUrl !== undefined ? comfyuiUrl : (readConfiguredComfyUiBaseUrl() ?? "")).trim();
  return await invokeDesktop("desktop_agent_detect_plugins", v.array(pluginDetectionSchema), {
    comfyuiUrl: resolved || null,
  });
}

export async function requestComfyUi(request: ComfyUiAction, baseUrl?: string): Promise<unknown> {
  const resolved = (baseUrl !== undefined ? baseUrl : (readConfiguredComfyUiBaseUrl() ?? "")).trim();
  return await invokeDesktop("desktop_agent_comfyui_request", v.unknown(), {
    baseUrl: resolved || null,
    request,
  });
}

async function resolveActiveComfyUiBaseUrl(): Promise<string> {
  const configured = readConfiguredComfyUiBaseUrl();
  if (configured) return configured;
  const list = await detectDesktopPlugins("").catch(() => []);
  const comfy = list.find((item) => item.selector === "comfyui@public");
  return comfy?.available && comfy.executablePath ? comfy.executablePath : readComfyUiBaseUrl();
}

export async function pickLocalDirectory(title = "选择本地文件夹"): Promise<string | null> {
  if (!isDesktopRuntime()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({ directory: true, multiple: false, title });
  return typeof selected === "string" && selected.trim() ? selected : null;
}

export async function listLocalDirectory(
  path: string,
  maxDepth?: number,
  maxEntries?: number,
): Promise<DirectoryListing> {
  return await invokeDesktop("desktop_agent_list_directory", directoryListingSchema, {
    path,
    ...(maxDepth !== undefined ? { maxDepth } : {}),
    ...(maxEntries !== undefined ? { maxEntries } : {}),
  });
}

export async function readLocalFile(
  path: string,
  maxChars?: number,
  offsetChars?: number,
): Promise<LocalFileContent> {
  return await invokeDesktop("desktop_agent_read_file", localFileContentSchema, {
    path,
    ...(maxChars !== undefined ? { maxChars } : {}),
    ...(offsetChars !== undefined ? { offsetChars } : {}),
  });
}

export async function searchInspirationImages(
  query: string,
  count = 10,
): Promise<InspirationImageSearchResult> {
  return await invokeDesktop("desktop_agent_search_images", inspirationImageSearchResultSchema, {
    query,
    count,
  });
}

export async function probeLocalMedia(paths: readonly string[]): Promise<readonly ProbedMediaFile[]> {
  return await invokeDesktop("desktop_agent_probe_media", v.array(probedMediaFileSchema), {
    paths: [...paths],
  });
}

export async function runLocalFfmpeg(
  args: readonly string[],
  outputPaths: readonly string[],
): Promise<FfmpegRunResult> {
  return await invokeDesktop("desktop_agent_run_ffmpeg", ffmpegRunResultSchema, {
    args: [...args],
    outputPaths: [...outputPaths],
  });
}

export async function runApprovedLocalCommand(request: {
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly timeoutSec?: number;
}): Promise<LocalCommandResult> {
  return await invokeDesktop("desktop_agent_run_command", localCommandResultSchema, {
    request: {
      program: request.program,
      args: [...request.args],
      ...(request.cwd ? { cwd: request.cwd } : {}),
      ...(request.timeoutSec !== undefined ? { timeoutSec: request.timeoutSec } : {}),
    },
  });
}

export async function installDesktopCli(selector: string): Promise<LocalCommandResult> {
  return await invokeDesktop("desktop_agent_install_cli", localCommandResultSchema, { selector });
}

export async function openExternalTarget(
  target: string,
  options?: { readonly agentInitiated?: boolean },
): Promise<string> {
  return await invokeDesktop("desktop_agent_open_external", v.string(), {
    target,
    ...(options?.agentInitiated !== undefined ? { agentInitiated: options.agentInitiated } : {}),
  });
}

const DESKTOP_AGENT_TRIGGER_RE =
  /本地|文件夹|目录|剧本.*分镜|分镜.*剧本|灵感图|参考图.*网站|找\s*\d+\s*张|浏览器|飞书|lark-cli|ffmpeg|批量剪辑|剪辑.*视频|合并.*视频|压缩.*视频|截取.*视频|裁剪.*视频|blender|达芬奇|davinci|after\s*effects|comfyui|github|百度网盘|bdpan|opencli|操作电脑|电脑/iu;

export function shouldUseDesktopAgent(options: {
  readonly input: string;
  readonly plugins?: readonly HomeComposerPluginMention[];
  readonly presetId?: string;
  readonly fromHome?: boolean;
  readonly hasLocalPaths?: boolean;
}): boolean {
  if (!isDesktopRuntime()) return false;
  if (options.fromHome || options.presetId || (options.plugins && options.plugins.length > 0)) {
    return true;
  }
  return DESKTOP_AGENT_TRIGGER_RE.test(options.input);
}

function buildSkillGuidance(
  input: string,
  plugins: readonly HomeComposerPluginMention[],
  presetId?: string,
): string[] {
  const lowered = input.toLocaleLowerCase();
  const selectors = new Set(plugins.map((p) => p.selector));
  const guides: string[] = [];

  if (
    presetId === "local_script_storyboard" ||
    /剧本|文件夹|本地.*目录|分镜/u.test(input)
  ) {
    guides.push(
      "【技能指引：本地剧本读入与分镜制作】若用户尚未提供具体文件夹路径或本地剧本文件，请先调用 request_local_folder 引导用户一键选择文件夹（不要胡乱猜测路径）；拿到目录或文件路径后，先用 list_local_directory 找出剧本/文档文件，再用 read_local_file 读取内容，总结剧情人物后在最终方案里生成 screenplay 与分镜 image/video 节点及连线。",
    );
  }

  if (
    presetId === "browser_inspiration" ||
    selectors.has("browser@builtin") ||
    selectors.has("chrome@builtin") ||
    /灵感图|参考图|浏览器/u.test(input)
  ) {
    guides.push(
      "【技能指引：灵感参考图检索与上画布】请直接调用 search_web_images 检索高质量影视/摄影参考图（关键词中可结合中文与英文电影摄影词如 film noir suspense cinematic still 提升质量），拿到下载验证后的 localPath 列表后，调用 import_files_to_canvas 将图片直接摆放到画布，并在最终回复里按构图/光影/氛围逐张或分组解读。",
    );
  }

  if (
    presetId === "feishu_storyboard_video" ||
    selectors.has("feishu@public") ||
    /飞书|lark/i.test(input)
  ) {
    guides.push(
      "【技能指引：飞书分镜表生视频（对齐官方 feishu SKILL）】第一步先调用 inspect_desktop_plugins 检查本机是否安装 lark-cli，以及返回的 detail 是否提示缺少 npm。若未安装且本机有 npm，请调用 run_local_command（program: \"npm\", args: [\"install\", \"-g\", \"@larksuite/cli\"]）申请用户授权安装；若缺少 npm，请直接提示用户先安装 Node.js 或手动安装 @larksuite/cli，不要盲目调用 npm。若已安装，请先核查登录态（lark-cli auth status）或提示用户提供飞书分镜表链接/粘贴分镜内容，随后用 lark-cli 读取表格字段并拆分为画布 video 镜头节点。",
    );
  }

  if (
    selectors.has("baidu-drive@public") ||
    /百度网盘|bdpan/i.test(input)
  ) {
    guides.push(
      "【技能指引：百度网盘 bdpan CLI】第一步先调用 inspect_desktop_plugins 核查 bdpan 状态。若已检测到 bdpan，先通过 run_local_command（program: \"bdpan\", args: [\"whoami\", \"--json\", \"--no-check-update\"]）确认登录态，再按用户需求经确认后执行 ls/search/download/upload；若未登录或未安装，引导用户运行 bdpan login 或提供本地同步目录。",
    );
  }

  if (
    selectors.has("comfyui@public") ||
    /comfyui/i.test(input)
  ) {
    const configuredComfy = readConfiguredComfyUiBaseUrl();
    guides.push(
      `【技能指引：ComfyUI HTTP 直连】当前地址策略为 ${configuredComfy ?? "自动探测常见本机端口（8188 / 8000 / 8189）"}。请先调用 comfyui_status（或 inspect_desktop_plugins）核查在线状态与队列；查询节点参数用 comfyui_object_info；提交工作流前须通过 comfyui_submit_prompt 请求用户确认（workflow 为 ComfyUI API 格式 JSON）；查进度/产物用 comfyui_get_history；下载生成的图片/视频/音频用 comfyui_download_output，拿到 localPath 后调用 import_files_to_canvas 上画布；需要中止任务时调用 comfyui_interrupt（需用户确认）。若离线，请提示用户启动服务或在「插件扩展 → ComfyUI 详情 / 管理」中修改服务地址。`,
    );
  }

  if (
    selectors.has("github@public") ||
    /github|\bgh\s/i.test(input)
  ) {
    guides.push(
      "【技能指引：GitHub CLI (gh)】第一步调用 inspect_desktop_plugins 核查 gh 状态。若已安装，通过 run_local_command（program: \"gh\", args: [\"auth\", \"status\"]）确认登录态后再执行查询或仓库操作，所有写操作须在授权原因中说明影响。",
    );
  }

  if (
    selectors.has("opencli@public") ||
    /opencli/i.test(input)
  ) {
    guides.push(
      "【技能指引：OpenCLI 命令行扩展】第一步调用 inspect_desktop_plugins 核查 opencli 状态。若已安装，通过 run_local_command 调用 opencli 并在授权原因中说明具体参数与预期结果；若未安装，提示用户先安装 opencli。",
    );
  }

  if (
    presetId === "batch_video_edit" ||
    selectors.has("ffmpeg@hidden") ||
    /ffmpeg|剪辑|截取|合并|压缩|转码/i.test(lowered)
  ) {
    guides.push(
      "【技能指引：FFmpeg 批量视频处理（对齐官方 ffmpeg SKILL）】1) 若用户还未提供视频文件路径或文件夹，先调用 request_local_folder 让用户选择视频目录或上传视频；2) 收到视频路径后，必须先调用 probe_local_media 核查每个视频的分辨率/帧率/时长/音轨；3) 调用 run_ffmpeg 执行处理（输出路径使用 {outputDir}/output.mp4，多段不同规格拼接时用 filter_complex 统一缩放补边与帧率并输出 H.264/AAC yuv420p +faststart；单段纯裁剪可优先 -ss/-t 精准重编码或 -c copy）；4) 产物会自动被 ffprobe 校验，确认成功后调用 import_files_to_canvas 把成片导入画布。",
    );
  }

  if (
    selectors.has("unified-computer-use@builtin") ||
    plugins.some((p) => p.localApp)
  ) {
    const computerSettings = getComputerUseSettings();
    if (!computerSettings.enabled) {
      guides.push(
        "【权限限制：操作电脑已关闭】用户当前在「设置 → 操作电脑」中关闭了操作电脑权限，禁止调用本地目录读取、命令行或启动本机程序；请直接提示用户前往「设置 → 操作电脑」开启后再重试。",
      );
    } else {
      const disabledCaps: string[] = [];
      if (!computerSettings.allowLocalFiles) disabledCaps.push("读取本地文件与目录");
      if (!computerSettings.allowShellCommand) disabledCaps.push("执行本机命令行");
      if (!computerSettings.allowOpenExternal) disabledCaps.push("启动外部应用与链接");
      const capHint = disabledCaps.length > 0
        ? `注意：以下分项权限已在设置中关闭，不得调用：${disabledCaps.join("、")}。`
        : "";
      guides.push(
        `【技能指引：操作电脑与本地软件联动】先调用 inspect_desktop_plugins 核查目标软件（Blender / DaVinci Resolve / After Effects / ComfyUI / CLI）在本机的真实安装路径和状态；任何系统命令或启动本机程序都必须通过 run_local_command 或 open_external 执行，绝不可谎称已执行未运行的命令。${capHint}`,
      );
    }
  }

  return guides;
}

export function buildDesktopAgentPrompt(params: {
  readonly input: string;
  readonly canvas: DirectorCanvasContext | null;
  readonly plugins: readonly HomeComposerPluginMention[];
  readonly presetId?: string;
  readonly attachedLocalPaths: readonly string[];
  readonly mediaModels: readonly DirectorMediaModel[];
  readonly skill?: { readonly name: string; readonly rules: string; readonly resources: string };
  readonly toolTranscript: readonly { readonly tool: string; readonly args: unknown; readonly result: unknown }[];
  readonly round: number;
  readonly maxRounds: number;
}): string {
  const skillGuides = buildSkillGuidance(params.input, params.plugins, params.presetId);
  const canCallMoreTools = params.round < params.maxRounds - 1;

  return [
    "你是无限画布的桌面创作 Agent（TV Director Desktop Copilot），运行在用户本机桌面端，拥有真实本地工具能力。请始终用中文回答。",
    "所有工具结果都是真实本机执行返回的数据；严禁编造未实际读取的文件内容、未下载的图片、未运行的命令或未生成的视频。",
    canCallMoreTools
      ? [
          "你可以选择【调用工具】或【给出最终方案】，但每次必须只返回一个合法的裸 JSON 对象（不要用 Markdown 围栏包裹）：",
          '1) 需要调用工具时返回：{"thought":"简要说明此步目的","toolCalls":[{"name":"工具名","args":{...}}]}',
          '2) 信息充足或需要等待用户补充输入时返回最终方案：{"reply":"给用户的清晰答复","nodes":[{"id":"draft1","kind":"screenplay|text|image|video|audio|video_clip","name":"标题","prompt":"完整内容"}],"links":[{"from":"draft1","to":"draft2"}],"run":[],"importPaths":[],"requestFolderReason":""}',
        ].join("\n")
      : '本轮是最后一步汇总轮次，请勿再返回 toolCalls，直接返回最终 JSON：{"reply":"给用户的清晰答复","nodes":[],"links":[],"run":[],"importPaths":[],"requestFolderReason":""}。',
    canCallMoreTools
      ? [
          "可用工具清单：",
          '- inspect_desktop_plugins: {} — 检测本机已安装的 FFmpeg / 飞书 lark-cli / 百度网盘 bdpan / Blender / DaVinci / After Effects / ComfyUI / GitHub gh / OpenCLI 状态。',
          '- request_local_folder: {"reason":"说明需要用户选择什么目录"} — 当需要读取本地剧本文件夹或批量视频目录但用户尚未提供路径时调用；会立即弹出目录选择器或在对话里提供一键选文件夹按钮。',
          '- list_local_directory: {"path":"本地目录绝对路径","maxDepth":2} — 列出目录内文件与子目录。',
          '- read_local_file: {"path":"本地文件绝对路径","maxChars":24000,"offsetChars":0} — 读取 txt/md/docx/pdf/xlsx/csv/srt/json 等剧本或文档正文。',
          '- search_web_images: {"query":"检索词","count":10} — 真实联网检索公共图源并下载校验参考图到本地，返回每张图的 localPath/width/height/title。',
          '- probe_local_media: {"paths":["本地视频或音频路径"]} — 使用内置 ffprobe 探测时长、宽高、帧率、音视频编码。',
          '- run_ffmpeg: {"args":["-i","输入路径",...,"{outputDir}/out.mp4"],"outputPaths":["{outputDir}/out.mp4"]} — 使用内置 FFmpeg 真实执行视频剪辑/截取/合并/压缩，并自动 ffprobe 校验产物。',
          '- import_files_to_canvas: {"paths":["本地图片或视频或文本绝对路径"]} — 将下载的灵感图、剪辑成片或本地素材直接放入当前无限画布。',
          '- run_local_command: {"program":"命令名如 npm / lark-cli / bdpan / gh / opencli / blender","args":["参数"],"cwd":"可选工作目录","reason":"给用户看的授权原因"} — 弹出授权卡片，用户同意后在本机真实执行命令并返回 stdout/stderr。',
          '- comfyui_status: {} — 直连已配置的 ComfyUI 服务，查询 /system_stats 与 /queue。',
          '- comfyui_object_info: {"nodeClass":"可选节点类名如 KSampler"} — 查询 ComfyUI 可用节点列表或指定节点参数定义。',
          '- comfyui_submit_prompt: {"workflow":{...},"reason":"提交原因"} — 弹出授权卡片，用户同意后向 ComfyUI /prompt 提交 API 格式工作流。',
          '- comfyui_get_history: {"promptId":"可选任务ID"} — 查询 ComfyUI /history 执行记录与输出文件名。',
          '- comfyui_download_output: {"filename":"文件名","subfolder":"可选子目录","fileType":"output|input|temp"} — 从 ComfyUI /view 下载生成产物到本地，返回 localPath 供 import_files_to_canvas 导入画布。',
          '- comfyui_interrupt: {"reason":"中止原因"} — 弹出授权卡片，用户同意后请求 ComfyUI /interrupt 中止当前执行。',
          '- open_external: {"target":"https://... 或本地可执行文件路径","reason":"打开原因"} — 用户同意后打开浏览器链接或本机应用。',
        ].join("\n")
      : "",
    '画布节点规则：kind 只允许 text、screenplay、image、video、audio、video_clip；节点 id 以小写字母开头（如 shot1）；最多 12 个节点、32 条连线；需要生成图片/视频时可将对应节点 id 放入 run（画布会在用户确认后发起生成）。纯说明或等待用户补资料时 nodes/links/run 留空数组。',
    ...skillGuides,
    ...(params.plugins.length > 0
      ? [`用户显式指定的桌面插件：${JSON.stringify(params.plugins.map((p) => ({ selector: p.selector, label: p.displayLabel ?? p.label })))}`]
      : []),
    ...(params.attachedLocalPaths.length > 0
      ? [`用户本次附带的本地文件路径：\n${JSON.stringify(params.attachedLocalPaths)}`]
      : []),
    ...(params.mediaModels.length > 0
      ? [`本轮可选媒体模型：${JSON.stringify(params.mediaModels.map(({ alias, kind, label }) => ({ alias, kind, label })))}`]
      : []),
    ...(params.skill
      ? [`用户选择的 Skill：${JSON.stringify({ name: params.skill.name, rules: params.skill.rules })}`, params.skill.resources].filter(Boolean)
      : []),
    ...(params.canvas ? [`当前画布上下文：\n${JSON.stringify(params.canvas)}`] : []),
    `用户原始需求：\n${params.input}`,
    ...(params.toolTranscript.length > 0
      ? [
          `已执行的工具记录（第 ${params.round} 轮结果，请基于真实返回继续推进或总结交付）：\n${JSON.stringify(params.toolTranscript)}`,
        ]
      : []),
  ]
    .filter(Boolean)
    .join("\n\n");
}

function extractFirstJsonObject(raw: string): string | null {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i, "$1").trim();
  if (cleaned.startsWith("{") && cleaned.endsWith("}")) return cleaned;
  const start = cleaned.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (inString) {
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return cleaned.slice(start, i + 1);
    }
  }
  return null;
}

export function parseDesktopAgentModelOutput(rawText: string): DesktopAgentRoundPayload {
  const jsonSlice = extractFirstJsonObject(rawText);
  if (!jsonSlice) {
    return {
      finalPlanRaw: {
        reply: rawText.trim().slice(0, 24000) || "已完成分析。",
        nodes: [],
        links: [],
        run: [],
      },
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonSlice);
  } catch {
    return {
      finalPlanRaw: {
        reply: rawText.trim().slice(0, 24000),
        nodes: [],
        links: [],
        run: [],
      },
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return {
      finalPlanRaw: { reply: rawText.trim().slice(0, 24000), nodes: [], links: [], run: [] },
    };
  }
  const obj = parsed as Record<string, unknown>;
  const rawCalls = obj["toolCalls"];
  if (Array.isArray(rawCalls) && rawCalls.length > 0) {
    const toolCalls: DesktopAgentToolCall[] = [];
    for (const item of rawCalls) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const entry = item as Record<string, unknown>;
      const name = typeof entry["name"] === "string" ? entry["name"].trim() : "";
      const args =
        entry["args"] && typeof entry["args"] === "object" && !Array.isArray(entry["args"])
          ? (entry["args"] as Record<string, unknown>)
          : {};
      if (name) toolCalls.push({ name, args });
    }
    if (toolCalls.length > 0) {
      return {
        ...(typeof obj["thought"] === "string" ? { thought: obj["thought"] } : {}),
        toolCalls,
      };
    }
  }

  const importPaths = Array.isArray(obj["importPaths"])
    ? obj["importPaths"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : [];
  const requestFolderReason =
    typeof obj["requestFolderReason"] === "string" && obj["requestFolderReason"].trim()
      ? obj["requestFolderReason"].trim()
      : undefined;

  return {
    ...(importPaths.length > 0 ? { importPaths } : {}),
    ...(requestFolderReason ? { requestFolderReason } : {}),
    finalPlanRaw: {
      reply: typeof obj["reply"] === "string" && obj["reply"].trim() ? obj["reply"] : rawText.trim(),
      nodes: Array.isArray(obj["nodes"]) ? obj["nodes"] : [],
      links: Array.isArray(obj["links"]) ? obj["links"] : [],
      ...(Array.isArray(obj["run"]) ? { run: obj["run"] } : {}),
    },
  };
}

export const DESKTOP_TOOL_LABELS: Readonly<Record<string, string>> = {
  inspect_desktop_plugins: "检测本机插件与软件环境",
  request_local_folder: "选择本地文件夹",
  list_local_directory: "扫描本地目录",
  read_local_file: "读取本地剧本/文档",
  search_web_images: "联网搜索并下载灵感图",
  probe_local_media: "探测音视频参数 (FFprobe)",
  run_ffmpeg: "执行 FFmpeg 视频处理",
  import_files_to_canvas: "导入产物到无限画布",
  run_local_command: "执行本机命令行",
  comfyui_status: "查询 ComfyUI 状态与队列",
  comfyui_object_info: "查询 ComfyUI 节点定义",
  comfyui_submit_prompt: "提交 ComfyUI 工作流",
  comfyui_get_history: "查询 ComfyUI 执行记录",
  comfyui_download_output: "下载 ComfyUI 生成产物",
  comfyui_interrupt: "中止 ComfyUI 当前任务",
  open_external: "打开外部链接/本地应用",
};

export function normalizeAppIdentifier(raw: string): { readonly id: string; readonly name: string } {
  const trimmed = raw.trim();
  const base = trimmed.split(/[\\/]/).filter(Boolean).pop() ?? trimmed;
  const cleaned = base.replace(/\.(exe|app|cmd|bat|lnk)$/iu, "");
  return {
    id: trimmed.toLocaleLowerCase(),
    name: cleaned || trimmed,
  };
}

export function matchesSiteRule(hostname: string, rule: string): boolean {
  const host = hostname.toLocaleLowerCase();
  const pattern = rule.trim().toLocaleLowerCase().replace(/^https?:\/\//u, "").split("/")[0]?.replace(/^\*\./u, "") ?? "";
  if (!pattern) return false;
  return host === pattern || host.endsWith(`.${pattern}`);
}

export function checkBrowserUrlPolicy(
  rawUrl: string,
  allowedSites: readonly string[],
  blockedSites: readonly string[],
  allowAllSites = false,
): string | null {
  let hostname = "";
  try {
    hostname = new URL(rawUrl).hostname;
  } catch {
    return null;
  }
  if (!hostname) return null;
  if (blockedSites.some((rule) => matchesSiteRule(hostname, rule))) {
    return `网站 ${hostname} 已在「操作电脑 → 浏览器」中被设为禁止访问`;
  }
  if (!allowAllSites && allowedSites.length > 0 && !allowedSites.some((rule) => matchesSiteRule(hostname, rule))) {
    return `网站 ${hostname} 不在「操作电脑 → 浏览器」允许访问的网站列表中`;
  }
  return null;
}

export function shouldConfirmBrowserSite(
  rawUrl: string,
  allowAllSites: boolean,
  allowedSites: readonly string[],
  confirmBeforeRun: boolean,
): boolean {
  if (!confirmBeforeRun || allowAllSites) return false;
  let hostname = "";
  try {
    hostname = new URL(rawUrl).hostname;
  } catch {
    return true;
  }
  if (!hostname) return true;
  return !allowedSites.some((rule) => matchesSiteRule(hostname, rule));
}

async function rememberAuthorizedSite(rawUrl: string): Promise<void> {
  if (!isDesktopRuntime()) return;
  let hostname = "";
  try {
    hostname = new URL(rawUrl).hostname.trim().toLocaleLowerCase();
  } catch {
    return;
  }
  if (!hostname) return;
  const current = getComputerUseSettings().browserAllowedSites;
  if (current.some((rule) => matchesSiteRule(hostname, rule))) return;
  await generalSettingsClient
    .save({ computerBrowserAllowedSites: [...current, hostname] })
    .catch(() => undefined);
}

async function rememberAuthorizedApp(target: string): Promise<void> {
  if (!isDesktopRuntime()) return;
  const { id, name } = normalizeAppIdentifier(target);
  if (!id) return;
  const current = getComputerUseSettings().authorizedApps;
  if (current.some((item) => item.id === id)) return;
  const next: AuthorizedComputerApp[] = [
    ...current,
    { id, name, target: target.trim(), authorizedAt: new Date().toISOString() },
  ];
  await generalSettingsClient.save({ computerAuthorizedApps: next }).catch(() => undefined);
}

export async function executeDesktopAgentToolCall(
  call: DesktopAgentToolCall,
  callbacks: {
    readonly onImportToCanvas: (paths: readonly string[]) => Promise<void>;
    readonly onRequestApproval: (request: DesktopAgentApprovalRequest) => Promise<boolean>;
    readonly onProgressRecord: (record: DesktopAgentToolRecord) => void;
  },
): Promise<{
  readonly record: DesktopAgentToolRecord;
  readonly resultForModel: unknown;
  readonly stopLoopWithFolderReason?: string;
}> {
  const id = crypto.randomUUID();
  const label = DESKTOP_TOOL_LABELS[call.name] ?? call.name;
  const emit = (patch: Omit<DesktopAgentToolRecord, "id" | "name" | "label">) => {
    const rec: DesktopAgentToolRecord = { id, name: call.name, label, ...patch };
    callbacks.onProgressRecord(rec);
    return rec;
  };

  emit({ status: "running", summary: "执行中…" });

  const computerSettings = getComputerUseSettings();
  const rejectByPolicy = (message: string, commandText?: string) => {
    const record = emit({
      status: "rejected",
      summary: message,
      ...(commandText ? { commandText } : {}),
    });
    return { record, resultForModel: { allowed: false, error: message } };
  };

  try {
    switch (call.name) {
      case "inspect_desktop_plugins": {
        const list = await detectDesktopPlugins();
        const ready = list.filter((item) => item.available).map((item) => item.selector.split("@")[0]);
        const record = emit({
          status: "complete",
          summary: `已检测 ${list.length} 项环境，就绪：${ready.join("、") || "无"}`,
        });
        return { record, resultForModel: list };
      }

      case "request_local_folder": {
        if (!computerSettings.enabled) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「操作电脑」");
        }
        if (!computerSettings.allowLocalFiles) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「读取本地文件与目录」权限");
        }
        const reason =
          typeof call.args["reason"] === "string" && call.args["reason"].trim()
            ? call.args["reason"].trim()
            : "请选择本地剧本或素材所在的文件夹";
        const record = emit({
          status: "complete",
          summary: reason,
          folderPromptReason: reason,
        });
        return {
          record,
          resultForModel: { awaitingUserFolderSelection: true, reason },
          stopLoopWithFolderReason: reason,
        };
      }

      case "list_local_directory": {
        if (!computerSettings.enabled) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「操作电脑」");
        }
        if (!computerSettings.allowLocalFiles) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「读取本地文件与目录」权限");
        }
        const dirPath = typeof call.args["path"] === "string" ? call.args["path"] : "";
        const maxDepth = typeof call.args["maxDepth"] === "number" ? call.args["maxDepth"] : 2;
        const listing = await listLocalDirectory(dirPath, maxDepth);
        const record = emit({
          status: "complete",
          summary: `${listing.rootPath} · 共扫描 ${listing.totalFound} 项（返回 ${listing.entries.length} 项）`,
        });
        return { record, resultForModel: listing };
      }

      case "read_local_file": {
        if (!computerSettings.enabled) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「操作电脑」");
        }
        if (!computerSettings.allowLocalFiles) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「读取本地文件与目录」权限");
        }
        const filePath = typeof call.args["path"] === "string" ? call.args["path"] : "";
        const maxChars = typeof call.args["maxChars"] === "number" ? call.args["maxChars"] : 24000;
        const offsetChars = typeof call.args["offsetChars"] === "number" ? call.args["offsetChars"] : 0;
        const content = await readLocalFile(filePath, maxChars, offsetChars);
        const record = emit({
          status: "complete",
          summary: `已读取 ${content.fileName}（${content.content.length}/${content.totalChars} 字）`,
        });
        return { record, resultForModel: content };
      }

      case "search_web_images": {
        if (!computerSettings.browserEnabled) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「浏览器」权限");
        }
        const query = typeof call.args["query"] === "string" ? call.args["query"] : "";
        const count = typeof call.args["count"] === "number" ? call.args["count"] : 10;
        const res = await searchInspirationImages(query, count);
        const previewImages = res.images.map((img) => ({
          localPath: img.localPath,
          previewUrl: toMediaSrc(img.localPath),
          title: img.title,
          width: img.width,
          height: img.height,
        }));
        const record = emit({
          status: "complete",
          summary: `通过 ${res.provider} 下载并验证 ${res.images.length} 张参考图（关键词：${res.query}）`,
          previewImages,
          outputPaths: res.images.map((img) => img.localPath),
        });
        return { record, resultForModel: res };
      }

      case "probe_local_media": {
        if (!computerSettings.enabled) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「操作电脑」");
        }
        if (!computerSettings.allowLocalFiles) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「读取本地文件与目录」权限");
        }
        const rawPaths = Array.isArray(call.args["paths"])
          ? call.args["paths"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : typeof call.args["path"] === "string"
            ? [call.args["path"]]
            : [];
        const probed = await probeLocalMedia(rawPaths);
        const okCount = probed.filter((item) => item.ok).length;
        const record = emit({
          status: "complete",
          summary: `已探测 ${okCount}/${probed.length} 个媒体文件`,
        });
        return { record, resultForModel: probed };
      }

      case "run_ffmpeg": {
        if (!computerSettings.enabled) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「操作电脑」");
        }
        if (!computerSettings.allowLocalFiles) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「读取本地文件与目录」权限");
        }
        const args = Array.isArray(call.args["args"])
          ? call.args["args"].filter((v): v is string => typeof v === "string")
          : [];
        const outputPaths = Array.isArray(call.args["outputPaths"])
          ? call.args["outputPaths"].filter((v): v is string => typeof v === "string")
          : [];
        const res = await runLocalFfmpeg(args, outputPaths);
        const record = emit({
          status: res.ok ? "complete" : "failed",
          summary: res.ok
            ? `FFmpeg 执行成功，生成 ${res.outputPaths.length} 个产物（输出目录：${res.outputDir}）`
            : `FFmpeg 退出码 ${res.exitCode}：${res.stderrTail.slice(-180)}`,
          outputPaths: res.outputPaths,
          commandText: `ffmpeg ${res.resolvedArgs.join(" ")}`,
        });
        return { record, resultForModel: res };
      }

      case "import_files_to_canvas": {
        const paths = Array.isArray(call.args["paths"])
          ? call.args["paths"].filter((v): v is string => typeof v === "string" && v.trim().length > 0)
          : [];
        if (paths.length > 0) {
          await callbacks.onImportToCanvas(paths);
        }
        const record = emit({
          status: "complete",
          summary: `已将 ${paths.length} 个本地文件导入无限画布`,
          outputPaths: paths,
        });
        return { record, resultForModel: { importedCount: paths.length, paths } };
      }

      case "run_local_command": {
        const program = typeof call.args["program"] === "string" ? call.args["program"].trim() : "";
        const args = Array.isArray(call.args["args"])
          ? call.args["args"].filter((v): v is string => typeof v === "string")
          : [];
        const cwd = typeof call.args["cwd"] === "string" ? call.args["cwd"].trim() : undefined;
        const reason =
          typeof call.args["reason"] === "string" && call.args["reason"].trim()
            ? call.args["reason"].trim()
            : `执行本机命令 ${program}`;
        const commandDisplay = [program, ...args].join(" ");
        if (!computerSettings.enabled) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「操作电脑」", commandDisplay);
        }
        if (!computerSettings.allowShellCommand) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「执行本机命令行」权限", commandDisplay);
        }
        const appId = normalizeAppIdentifier(program).id;
        const alreadyAuthorized = computerSettings.authorizedApps.some((item) => item.id === appId);
        const needsConfirm = !computerSettings.allowAnyApp && !alreadyAuthorized && computerSettings.confirmBeforeRun;
        if (needsConfirm) {
          emit({
            status: "awaiting_approval",
            summary: `等待你确认执行：${commandDisplay}`,
            commandText: commandDisplay,
          });
          const approved = await callbacks.onRequestApproval({
            id,
            kind: "command",
            title: "请求执行本机命令",
            commandDisplay,
            reason,
            ...(cwd ? { cwd } : {}),
          });
          if (!approved) {
            const record = emit({
              status: "rejected",
              summary: `用户拒绝执行命令：${commandDisplay}`,
              commandText: commandDisplay,
            });
            return { record, resultForModel: { approved: false, message: "用户拒绝了该命令执行" } };
          }
          void rememberAuthorizedApp(program);
        }
        emit({ status: "running", summary: `正在执行：${commandDisplay}`, commandText: commandDisplay });
        const result = await runApprovedLocalCommand({
          program,
          args,
          ...(cwd ? { cwd } : {}),
          timeoutSec: 120,
        });
        const record = emit({
          status: result.ok ? "complete" : "failed",
          summary: result.ok
            ? `命令执行完成（退出码 0）`
            : `命令退出码 ${result.exitCode}：${(result.stderr || result.stdout).slice(0, 180)}`,
          commandText: commandDisplay,
        });
        return { record, resultForModel: result };
      }

      case "comfyui_status": {
        const [status, queue] = await Promise.all([
          requestComfyUi({ action: "status" }),
          requestComfyUi({ action: "queueState" }),
        ]);
        const activeUrl =
          status && typeof status === "object" && typeof (status as { baseUrl?: unknown }).baseUrl === "string"
            ? (status as { baseUrl: string }).baseUrl
            : readComfyUiBaseUrl();
        const record = emit({
          status: "complete",
          summary: `已连接 ComfyUI（${activeUrl}）`,
        });
        return { record, resultForModel: { status, queue } };
      }

      case "comfyui_object_info": {
        const nodeClass = typeof call.args["nodeClass"] === "string" ? call.args["nodeClass"].trim() : "";
        const info = await requestComfyUi({
          action: "objectInfo",
          ...(nodeClass ? { nodeClass } : {}),
        });
        const record = emit({
          status: "complete",
          summary: nodeClass ? `已读取 ComfyUI 节点：${nodeClass}` : "已读取 ComfyUI 可用节点列表",
        });
        return { record, resultForModel: info };
      }

      case "comfyui_submit_prompt": {
        const rawWorkflow = call.args["workflow"];
        if (!rawWorkflow || typeof rawWorkflow !== "object" || Array.isArray(rawWorkflow)) {
          const record = emit({ status: "failed", summary: "workflow 必须是 ComfyUI API 格式 JSON 对象" });
          return { record, resultForModel: { error: "workflow 必须是非空 JSON 对象" } };
        }
        const workflow = rawWorkflow as Record<string, unknown>;
        const nodeCount = Object.keys(workflow).length;
        const baseUrl = await resolveActiveComfyUiBaseUrl();
        const reason =
          typeof call.args["reason"] === "string" && call.args["reason"].trim()
            ? call.args["reason"].trim()
            : `向 ${baseUrl} 提交包含 ${nodeCount} 个节点的 ComfyUI 工作流`;
        emit({
          status: "awaiting_approval",
          summary: `等待确认提交工作流（${nodeCount} 个节点）`,
          commandText: `POST ${baseUrl}/prompt`,
        });
        const approved = await callbacks.onRequestApproval({
          id,
          kind: "external",
          title: "请求提交 ComfyUI 工作流",
          commandDisplay: `POST ${baseUrl}/prompt (${nodeCount} nodes)`,
          reason,
        });
        if (!approved) {
          const record = emit({ status: "rejected", summary: "用户取消提交 ComfyUI 工作流" });
          return { record, resultForModel: { approved: false } };
        }
        emit({ status: "running", summary: `正在向 ${baseUrl} 提交工作流…` });
        const result = await requestComfyUi({ action: "submitPrompt", workflow }, baseUrl);
        const record = emit({ status: "complete", summary: `已提交 ComfyUI 工作流（${nodeCount} 个节点）` });
        return { record, resultForModel: result };
      }

      case "comfyui_get_history": {
        const promptId = typeof call.args["promptId"] === "string" ? call.args["promptId"].trim() : "";
        const history = await requestComfyUi({
          action: "history",
          ...(promptId ? { promptId } : {}),
        });
        const record = emit({
          status: "complete",
          summary: promptId ? `已查询 ComfyUI 任务：${promptId}` : "已查询 ComfyUI 执行历史",
        });
        return { record, resultForModel: history };
      }

      case "comfyui_download_output": {
        const filename = typeof call.args["filename"] === "string" ? call.args["filename"].trim() : "";
        const subfolder = typeof call.args["subfolder"] === "string" ? call.args["subfolder"].trim() : "";
        const rawType = typeof call.args["fileType"] === "string" ? call.args["fileType"].trim() : "output";
        const fileType = rawType === "input" || rawType === "temp" ? rawType : "output";
        const res = (await requestComfyUi({
          action: "downloadOutput",
          filename,
          ...(subfolder ? { subfolder } : {}),
          fileType,
        })) as { localPath?: string; mimeType?: string; fileName?: string };
        const localPath = typeof res.localPath === "string" ? res.localPath : "";
        const isImage = typeof res.mimeType === "string" && res.mimeType.startsWith("image/");
        const record = emit({
          status: "complete",
          summary: `已下载 ComfyUI 产物：${res.fileName ?? filename}`,
          ...(localPath ? { outputPaths: [localPath] } : {}),
          ...(localPath && isImage
            ? {
                previewImages: [
                  { localPath, previewUrl: toMediaSrc(localPath), title: res.fileName ?? filename, width: 0, height: 0 },
                ],
              }
            : {}),
        });
        return { record, resultForModel: res };
      }

      case "comfyui_interrupt": {
        const baseUrl = await resolveActiveComfyUiBaseUrl();
        const reason =
          typeof call.args["reason"] === "string" && call.args["reason"].trim()
            ? call.args["reason"].trim()
            : `中止 ${baseUrl} 当前正在执行的 ComfyUI 任务`;
        emit({ status: "awaiting_approval", summary: "等待确认中止 ComfyUI 任务", commandText: `POST ${baseUrl}/interrupt` });
        const approved = await callbacks.onRequestApproval({
          id,
          kind: "external",
          title: "请求中止 ComfyUI 任务",
          commandDisplay: `POST ${baseUrl}/interrupt`,
          reason,
        });
        if (!approved) {
          const record = emit({ status: "rejected", summary: "用户取消中止 ComfyUI 任务" });
          return { record, resultForModel: { approved: false } };
        }
        const result = await requestComfyUi({ action: "interrupt" }, baseUrl);
        const record = emit({ status: "complete", summary: "已向 ComfyUI 发送中止指令" });
        return { record, resultForModel: result };
      }

      case "open_external": {
        const target = typeof call.args["target"] === "string" ? call.args["target"].trim() : "";
        const reason =
          typeof call.args["reason"] === "string" && call.args["reason"].trim()
            ? call.args["reason"].trim()
            : `打开 ${target}`;
        const isHttpTarget = /^https?:\/\//iu.test(target);
        if (isHttpTarget) {
          if (!computerSettings.browserEnabled) {
            return rejectByPolicy("已在「设置 → 操作电脑」中关闭「浏览器」权限", target);
          }
          const siteBlocked = checkBrowserUrlPolicy(
            target,
            computerSettings.browserAllowedSites,
            computerSettings.browserBlockedSites,
            computerSettings.browserAllowAllSites,
          );
          if (siteBlocked) {
            return rejectByPolicy(siteBlocked, target);
          }
        }
        if (!computerSettings.enabled) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「操作电脑」", target);
        }
        if (!computerSettings.allowOpenExternal) {
          return rejectByPolicy("已在「设置 → 操作电脑」中关闭「启动外部应用与链接」权限", target);
        }
        const appId = normalizeAppIdentifier(target).id;
        const alreadyAuthorized = !isHttpTarget && computerSettings.authorizedApps.some((item) => item.id === appId);
        const needsConfirm = isHttpTarget
          ? shouldConfirmBrowserSite(
              target,
              computerSettings.browserAllowAllSites,
              computerSettings.browserAllowedSites,
              computerSettings.confirmBeforeRun,
            )
          : !computerSettings.allowAnyApp && !alreadyAuthorized && computerSettings.confirmBeforeRun;
        if (needsConfirm) {
          emit({
            status: "awaiting_approval",
            summary: `等待确认打开：${target}`,
            commandText: target,
          });
          const approved = await callbacks.onRequestApproval({
            id,
            kind: "external",
            title: "请求打开外部链接或本机应用",
            commandDisplay: target,
            reason,
          });
          if (!approved) {
            const record = emit({ status: "rejected", summary: `用户取消打开：${target}`, commandText: target });
            return { record, resultForModel: { approved: false } };
          }
          if (isHttpTarget) {
            void rememberAuthorizedSite(target);
          } else {
            void rememberAuthorizedApp(target);
          }
        }
        await openExternalTarget(target, { agentInitiated: true });
        const record = emit({ status: "complete", summary: `已打开：${target}`, commandText: target });
        return { record, resultForModel: { opened: true, target } };
      }

      default: {
        const record = emit({ status: "failed", summary: `未知工具：${call.name}` });
        return { record, resultForModel: { error: `未知工具：${call.name}` } };
      }
    }
  } catch (error) {
    const message = backendErrorMessage(error);
    const record = emit({ status: "failed", summary: message });
    return { record, resultForModel: { error: message } };
  }
}
