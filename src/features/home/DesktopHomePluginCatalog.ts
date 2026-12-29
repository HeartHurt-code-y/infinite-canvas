import type { PromptReferenceInput } from "../../lib/backend";
import type { CustomAgentSkill } from "../create/createAgentModel";
import type { DirectorSkill } from "../workspace/directorSkills";

export type DesktopPluginGroup = "computer-use" | "software" | "plugin";

export type DesktopPluginBrandIcon =
  | "PluginComputerUse"
  | "PluginBlender"
  | "PluginDavinci"
  | "PluginAfterEffects"
  | "PluginComfyui"
  | "PluginFeishu"
  | "PluginBaidu"
  | "PluginGithub"
  | "PluginNotion"
  | "PluginOpencli"
  | "PluginBrowser"
  | "PluginChrome"
  | "PluginFfmpeg"
  | "PluginAppTools";

export interface DesktopPluginMcpInfo {
  readonly name: string;
  readonly transport: string;
}

export interface DesktopPluginSkillInfo {
  readonly name: string;
  readonly description: string;
}

export interface DesktopPluginInstallMeta {
  readonly command?: string;
  readonly windowsCommand?: string;
  readonly macCommand?: string;
  readonly canAutoInstall?: boolean;
  readonly docsUrl: string;
  readonly docsLabel: string;
  readonly clientUrl?: string;
  readonly clientLabel?: string;
  readonly postInstallHint?: string;
}

export interface DesktopPluginDetailMeta {
  readonly subtitle: string;
  readonly description: string;
  readonly showcaseGradient: string;
  readonly promptTagColor: string;
  readonly samplePrompts: readonly string[];
  readonly mcpServer?: DesktopPluginMcpInfo;
  readonly skill: DesktopPluginSkillInfo;
  readonly capabilities: readonly string[];
  readonly install?: DesktopPluginInstallMeta;
}

export interface DesktopPluginDefinition {
  readonly selector: string;
  readonly label: string;
  readonly localApp: boolean;
  readonly group: DesktopPluginGroup;
  readonly description: string;
  readonly runtimeLabel: string;
  readonly samplePrompt: string;
  readonly monogram: string;
  readonly tileColor: string;
  readonly tileTextColor?: string;
  readonly brandIcon: DesktopPluginBrandIcon;
  readonly showInComposerMenu?: boolean;
  readonly detail?: DesktopPluginDetailMeta;
}

export interface DesktopPluginDetection {
  readonly selector: string;
  readonly available: boolean;
  readonly detail: string;
  readonly executablePath?: string | null | undefined;
  readonly version?: string | null | undefined;
}

export interface DesktopPluginPreferenceMap {
  readonly [selector: string]: boolean;
}

export interface HomeComposerAttachment {
  readonly id: string;
  readonly kind: "image" | "video" | "audio" | "document";
  readonly label: string;
  readonly localPath?: string;
  readonly mimeType?: string;
  readonly byteSize?: number;
  readonly previewUrl?: string;
  readonly reference?: PromptReferenceInput;
}

export interface HomeComposerPluginMention {
  readonly selector: string;
  readonly label: string;
  readonly localApp?: boolean;
  readonly displayLabel?: string;
  readonly brandIcon?: DesktopPluginBrandIcon;
  readonly monogram?: string;
  readonly tileColor?: string;
  readonly tileTextColor?: string;
}

export interface HomeComposerSubmitPayload {
  readonly prompt: string;
  readonly attachments: readonly HomeComposerAttachment[];
  readonly localFilePaths: readonly string[];
  readonly skill: DirectorSkill | null;
  readonly plugins: readonly HomeComposerPluginMention[];
  readonly autoSend: boolean;
  readonly computerUseWelcome: boolean;
  readonly presetId?: string;
  readonly skillAssistant?: boolean;
  readonly editSkill?: CustomAgentSkill;
}

export const COMPUTER_USE_SELECTOR = "unified-computer-use@builtin";

/** 对齐原版 LibTV Desktop module-18983.js / module-477698.js 的桌面插件清单。 */
export const DESKTOP_PLUGIN_CATALOG: readonly DesktopPluginDefinition[] = [
  {
    selector: COMPUTER_USE_SELECTOR,
    label: "操作电脑",
    localApp: false,
    group: "computer-use",
    description: "授权后协同调用本机应用、终端命令与本地文件目录，完成跨软件创作流程。",
    runtimeLabel: "内置桌面能力",
    samplePrompt: "帮我检查本机已安装的创作软件与命令行工具，并给出下一步协同方案",
    monogram: "电脑",
    tileColor: "#2F6BFF",
    tileTextColor: "#FFFFFF",
    brandIcon: "PluginComputerUse",
    showInComposerMenu: true,
    detail: {
      subtitle: "操作网页、本地软件与文件",
      description:
        "Agent 可在授权后读取本地文件与目录、执行受控命令行、联网检索参考素材并导入画布，也可打开本地软件协同完成剪辑和导出。高风险命令与外部程序均需你确认后执行；关闭「操作电脑」后，Agent 不再调用本地软件与系统命令。",
      showcaseGradient:
        "radial-gradient(circle at 82% 18%, rgba(164, 214, 236, 0.58), transparent 46%), linear-gradient(125deg, #215780 0%, #2478ad 48%, #1e6f9f 100%)",
      promptTagColor: "#4fb4ff",
      samplePrompts: [
        "检查本机已安装的创作软件与命令行工具，并给出下一步协同方案。",
        "读取我本地文件夹里的剧本，理解剧情要点并规划分镜方案。",
        "打开我本地的 Blender 或达芬奇，按分镜顺序协同整理素材并核对结果。",
      ],
      mcpServer: {
        name: "desktop-agent",
        transport: "Tauri IPC 内置工具",
      },
      skill: {
        name: "computer-use",
        description:
          "用「操作电脑」完成本地任务的工作流：先核查插件与目标软件状态、确认路径与授权后再执行目录读取、命令或启动应用并核对结果。",
      },
      capabilities: [
        "local-files",
        "shell-approval",
        "asset-collection",
        "desktop-observation",
        "app-coordination",
      ],
    },
  },
  {
    selector: "blender@public",
    label: "Blender",
    localApp: true,
    group: "software",
    description: "读取场景与相机，配合本地 Blender 脚本生成预演视频并回传画布。",
    runtimeLabel: "本地软件联动",
    samplePrompt: "使用我电脑上的 Blender，做一个场景描述的预演视频，主要强调运镜切镜、人物站位",
    monogram: "Bl",
    tileColor: "#2A2118",
    tileTextColor: "#E87D0D",
    brandIcon: "PluginBlender",
    showInComposerMenu: true,
    detail: {
      subtitle: "用操作电脑使用原生 Blender",
      description:
        "联动本机安装的 Blender 可执行程序或命令行，在授权后辅助执行场景脚本、运镜切镜与预演渲染流程，并将输出成片导入画布继续创作。未安装时可先确认本机路径。",
      showcaseGradient:
        "radial-gradient(circle at 80% 16%, rgba(255, 198, 138, 0.42), transparent 46%), linear-gradient(125deg, #5d3210 0%, #a5540c 52%, #6d360d 100%)",
      promptTagColor: "#ff9b42",
      samplePrompts: [
        "检查我电脑上的 Blender 安装状态，并规划一个运镜预演脚本方案。",
        "做一个室内追逐戏的 Blender 预演视频，强调运镜切镜与人物站位。",
        "读取我指定的 .blend 工程文件，整理渲染参数并导出预览片段到画布。",
      ],
      skill: {
        name: "blender",
        description:
          "配合「操作电脑」检测本机 Blender 路径与版本，按授权执行脚本或启动程序并核对导出产物。",
      },
      capabilities: [
        "local-app",
        "3d-previs",
        "camera-layout",
        "script-automation",
        "asset-import",
      ],
      install: {
        canAutoInstall: false,
        docsUrl: "https://www.blender.org/download/",
        docsLabel: "官网下载",
      },
    },
  },
  {
    selector: "davinci-resolve@hidden",
    label: "DaVinci Resolve",
    localApp: true,
    group: "software",
    description: "对接本机达芬奇工程与素材时间线，完成粗剪、节奏卡点与调色导出。",
    runtimeLabel: "本地软件联动",
    samplePrompt: "我提供一批素材，使用我电脑上的达芬奇，把素材/时间线精剪成一条成片，按节奏卡点、统一调色并导出",
    monogram: "Dv",
    tileColor: "#1F1F1F",
    tileTextColor: "#D9D9D9",
    brandIcon: "PluginDavinci",
    showInComposerMenu: true,
  },
  {
    selector: "after-effects@hidden",
    label: "After Effects",
    localApp: true,
    group: "software",
    description: "协同本地 After Effects 合成、动效模板与镜头包装脚本执行。",
    runtimeLabel: "本地软件联动",
    samplePrompt: "请打开我本地的After Effects，执行：为当前镜头素材建立片头字幕与转场合成",
    monogram: "Ae",
    tileColor: "#00005B",
    tileTextColor: "#9999FF",
    brandIcon: "PluginAfterEffects",
    showInComposerMenu: true,
  },
  {
    selector: "comfyui@public",
    label: "ComfyUI",
    localApp: false,
    group: "plugin",
    description: "直连自定义 ComfyUI（默认 127.0.0.1:8188）HTTP API，查询节点、提交工作流并回传生成产物。",
    runtimeLabel: "本地 / 局域网 HTTP 服务",
    samplePrompt: "检查 ComfyUI 服务状态与可用节点，并结合我的提示词规划生图工作流",
    monogram: "CU",
    tileColor: "#0B2E2E",
    tileTextColor: "#4DD0C4",
    brandIcon: "PluginComfyui",
    showInComposerMenu: true,
    detail: {
      subtitle: "直连 ComfyUI HTTP API，支持自定义服务地址",
      description:
        "通过 HTTP API 直连本地或局域网中的 ComfyUI 服务（默认 http://127.0.0.1:8188），支持查询服务状态、队列与节点定义，在授权后提交 API 格式工作流并下载产物回传画布。",
      showcaseGradient:
        "radial-gradient(circle at 82% 20%, rgba(240, 255, 65, 0.28), transparent 44%), linear-gradient(125deg, #101e8d 0%, #1d36d8 52%, #13259f 100%)",
      promptTagColor: "#8ea8ff",
      samplePrompts: [
        "检查当前 ComfyUI 服务状态与执行队列，并确认可用节点。",
        "查询 KSampler 节点参数定义，结合我的提示词规划生图工作流。",
        "查看最近一次 ComfyUI 执行记录，并将生成产物下载导入画布。",
      ],
      mcpServer: {
        name: "comfyui-http",
        transport: "HTTP API（未手填时自动探测 8188 / 8000 / 8189）",
      },
      skill: {
        name: "comfyui",
        description:
          "调用 ComfyUI /system_stats、/queue、/object_info、/prompt 与 /history 接口，授权提交并回传产物。",
      },
      capabilities: [
        "http-api",
        "workflow-execution",
        "node-inspection",
        "queue-status",
        "asset-import",
      ],
    },
  },
  {
    selector: "feishu@public",
    label: "飞书",
    localApp: false,
    group: "plugin",
    description: "通过飞书官方 CLI（lark-cli）读取飞书多维表格、表格或文档中的分镜表并批量生成视频。",
    runtimeLabel: "命令行插件 (lark-cli)",
    samplePrompt: "我提供一个飞书分镜表，请你帮我生成视频（如果未安装飞书 CLI，请你帮我安装并连接）",
    monogram: "飞书",
    tileColor: "#FFFFFF",
    tileTextColor: "#00D0B0",
    brandIcon: "PluginFeishu",
    showInComposerMenu: true,
    detail: {
      subtitle: "操作飞书文档、表格、消息与日程",
      description:
        "通过飞书官方 CLI（lark-cli）在授权后读取飞书多维表格、电子表格或文档中的分镜数据，辅助批量整理镜头并规划生成任务。未检测到时可在对话中授权安装 @larksuite/cli。",
      showcaseGradient:
        "radial-gradient(circle at 80% 18%, rgba(125, 255, 232, 0.36), transparent 46%), linear-gradient(125deg, #0d4b63 0%, #0f766e 48%, #1d4ed8 100%)",
      promptTagColor: "#38f0d4",
      samplePrompts: [
        "检查本机飞书 CLI（lark-cli）安装状态，若未安装请帮我规划安装步骤。",
        "我提供一个飞书分镜表，请读取镜头信息并生成对应画布节点。",
        "读取飞书文档里的脚本大纲，整理出角色清单与场景分镜表。",
      ],
      skill: {
        name: "feishu",
        description:
          "基于官方 lark-cli 与用户授权读取飞书表格和文档内容，按分镜结构回填到无限画布。",
      },
      capabilities: [
        "cli-integration",
        "feishu-docs",
        "feishu-bitable",
        "storyboard-sync",
      ],
      install: {
        command: "npm install -g @larksuite/cli",
        canAutoInstall: true,
        docsUrl: "https://github.com/larksuite/cli",
        docsLabel: "官方仓库",
        postInstallHint: "如需登录飞书，可在终端运行 lark-cli config init 与 lark-cli auth login --recommend",
      },
    },
  },
  {
    selector: "baidu-drive@public",
    label: "百度网盘",
    localApp: false,
    group: "plugin",
    description: "用官方 bdpan CLI 读取与整理百度网盘中的剧本、素材包或导出成片回传。",
    runtimeLabel: "命令行插件 (bdpan)",
    samplePrompt: "帮我整理本地与百度网盘中的项目素材，按镜头分类并导入画布",
    monogram: "网盘",
    tileColor: "#FFFFFF",
    tileTextColor: "#009DFF",
    brandIcon: "PluginBaidu",
    showInComposerMenu: true,
    detail: {
      subtitle: "用官方 bdpan CLI 操作网盘应用目录",
      description:
        "支持探测官方 bdpan CLI 与本机百度网盘客户端。在授权后可操作网盘应用目录中的剧本、参考素材包与导出成片，也可配合本地同步目录完成归档与导入。",
      showcaseGradient:
        "radial-gradient(circle at 82% 20%, rgba(173, 226, 255, 0.5), transparent 46%), linear-gradient(125deg, #0b4a8f 0%, #0284c7 52%, #0c569c 100%)",
      promptTagColor: "#57c1ff",
      samplePrompts: [
        "检查本机 bdpan CLI 与百度网盘客户端状态，给出连接或同步目录建议。",
        "整理百度网盘应用目录里的项目素材，按镜头分类并规划导入画布。",
        "把本地筛选后的剧本与参考图打包归档到百度网盘指定目录。",
      ],
      skill: {
        name: "baidu-drive",
        description:
          "通过 bdpan CLI 或本地同步目录读取、归档剧本与素材，并经授权后导入画布。",
      },
      capabilities: [
        "cli-integration",
        "cloud-storage",
        "asset-organization",
        "asset-import",
      ],
      install: {
        canAutoInstall: false,
        docsUrl: "https://github.com/baidu-netdisk/bdpan-storage",
        docsLabel: "安装说明",
        clientUrl: "https://pan.baidu.com/download",
        clientLabel: "客户端下载",
      },
    },
  },
  {
    selector: "github@public",
    label: "GitHub",
    localApp: false,
    group: "plugin",
    description: "调用本机 gh CLI 查询仓库、读取脚本文档或同步自动化工作流配置。",
    runtimeLabel: "命令行插件 (gh)",
    samplePrompt: "检查本机 GitHub CLI 状态并列出最近仓库中的脚本文档",
    monogram: "GH",
    tileColor: "#161B22",
    tileTextColor: "#FFFFFF",
    brandIcon: "PluginGithub",
    showInComposerMenu: true,
    detail: {
      subtitle: "调用本机 gh CLI 查询与管理 GitHub 仓库",
      description:
        "通过本机已安装的 GitHub CLI（gh）在授权后查询仓库信息、读取脚本文档或核对自动化工作流配置，所有命令执行前都会弹窗确认。",
      showcaseGradient:
        "radial-gradient(circle at 82% 18%, rgba(168, 182, 204, 0.34), transparent 48%), linear-gradient(125deg, #161b22 0%, #2a3441 52%, #1b222c 100%)",
      promptTagColor: "#c5d1e0",
      samplePrompts: [
        "检查本机 GitHub CLI（gh）安装与登录状态。",
        "列出我最近更新的仓库，并查看其中的脚本文档说明。",
        "读取指定仓库中的工作流配置文件，总结可执行步骤。",
      ],
      skill: {
        name: "github",
        description:
          "经用户授权后调用 gh CLI 查询仓库、文档与工作流，返回真实命令输出。",
      },
      capabilities: [
        "cli-integration",
        "repository-read",
        "workflow-inspection",
        "shell-approval",
      ],
      install: {
        windowsCommand: "winget install --id GitHub.cli -e --accept-source-agreements --accept-package-agreements",
        macCommand: "brew install gh",
        canAutoInstall: true,
        docsUrl: "https://cli.github.com/",
        docsLabel: "官网下载",
        postInstallHint: "如需登录账号，可在终端运行 gh auth login",
      },
    },
  },
  {
    selector: "notion@public",
    label: "Notion",
    localApp: false,
    group: "plugin",
    description: "读写 Notion 页面与数据库，用于整理剧本、分镜表与项目资料（需用户自行接入 Notion MCP 或 CLI）。",
    runtimeLabel: "Notion MCP / CLI（用户自配）",
    samplePrompt: "读取我的 Notion 分镜数据库，整理镜头清单并规划画布节点",
    monogram: "N",
    tileColor: "#FFFFFF",
    tileTextColor: "#000000",
    brandIcon: "PluginNotion",
    showInComposerMenu: true,
    detail: {
      subtitle: "读写 Notion 文档与数据库",
      description:
        "让 Agent 按 Notion 页面与数据库结构读取剧本、分镜表与资料库。本应用不内置 Notion 凭据与客户端：需先在本机接入 Notion 官方 MCP 或可用的 Notion 命令行工具，Agent 会先检测可用工具，缺失时如实说明并给出接入指引，不会虚构读写结果。",
      showcaseGradient:
        "radial-gradient(circle at 82% 18%, rgba(255, 255, 255, 0.22), transparent 46%), linear-gradient(125deg, #1f1f1f 0%, #3a3a3a 52%, #242424 100%)",
      promptTagColor: "#e6e6e6",
      samplePrompts: [
        "检查本机是否已接入 Notion 工具，并说明可用的读写能力。",
        "读取我指定的 Notion 分镜数据库，整理成镜头清单。",
        "把当前画布的镜头脚本整理成适合写入 Notion 的 Markdown 表格。",
      ],
      skill: {
        name: "notion",
        description:
          "先核查本机可用的 Notion MCP / CLI 工具，再按授权读取或整理页面与数据库内容；无可用工具时如实告知并给出接入指引。",
      },
      capabilities: ["notion-pages", "notion-databases", "storyboard-sync", "shell-approval"],
      install: {
        canAutoInstall: false,
        docsUrl: "https://developers.notion.com/docs/get-started-with-mcp",
        docsLabel: "Notion MCP 接入说明",
      },
    },
  },
  {
    selector: "opencli@public",
    label: "OpenCLI",
    localApp: false,
    group: "plugin",
    description: "调用本机 opencli 命令行工具，执行结构化网站或脚本工作流。",
    runtimeLabel: "命令行插件 (opencli)",
    samplePrompt: "检查本机可用 CLI 工具链并执行指定批处理脚本",
    monogram: "OC",
    tileColor: "#121722",
    tileTextColor: "#38BDF8",
    brandIcon: "PluginOpencli",
    showInComposerMenu: true,
    detail: {
      subtitle: "调用本机 opencli 命令行工具执行结构化工作流",
      description:
        "探测本机 opencli 命令行工具并在授权后执行结构化网站查询或批处理脚本工作流。所有外部命令均会先展示命令详情等待你确认。",
      showcaseGradient:
        "radial-gradient(circle at 80% 18%, rgba(125, 211, 252, 0.42), transparent 46%), linear-gradient(125deg, #0c2c44 0%, #0369a1 52%, #12344d 100%)",
      promptTagColor: "#56ccf8",
      samplePrompts: [
        "检查本机 opencli 工具是否已安装，并说明可用执行环境。",
        "使用 opencli 调用我指定的站点查询命令，把结果整理为清单。",
        "执行自定义 CLI 批处理脚本，并在完成后核对输出产物。",
      ],
      skill: {
        name: "opencli",
        description:
          "先检测 opencli 可用性，再经用户确认执行结构化站点或脚本命令并汇报真实结果。",
      },
      capabilities: [
        "cli-integration",
        "structured-web",
        "batch-scripting",
        "shell-approval",
      ],
      install: {
        command: "npm install -g @jackwener/opencli",
        canAutoInstall: true,
        docsUrl: "https://github.com/jackwener/OpenCLI",
        docsLabel: "官方仓库",
        postInstallHint: "如需连接已登录 Chrome，可按官方仓库说明加载浏览器扩展",
      },
    },
  },
  {
    selector: "ffmpeg@hidden",
    label: "FFmpeg 视频处理",
    localApp: false,
    group: "plugin",
    description: "使用应用内置 FFmpeg / FFprobe 引擎批量完成视频裁剪、拼接、压缩、调速与音频提取。",
    runtimeLabel: "内置 FFmpeg 引擎",
    samplePrompt: "我提供一批视频素材，帮我做剪辑、截取、合并或者压缩视频（使用FFmpeg视频处理工具）",
    monogram: "FF",
    tileColor: "#1A1A1A",
    tileTextColor: "#FFFFFF",
    brandIcon: "PluginFfmpeg",
    showInComposerMenu: false,
  },
];

export const DESKTOP_PLUGIN_DISPLAY_ORDER = [
  "unified-computer-use@builtin",
  "baidu-drive@public",
  "blender@public",
  "comfyui@public",
  "feishu@public",
  "github@public",
  "notion@public",
  "opencli@public",
] as const;

export const DESKTOP_PLUGIN_SUMMARIES: Readonly<Record<string, string>> = {
  "unified-computer-use@builtin": "读取本地文件、执行受控命令与协同本机软件",
  "baidu-drive@public": "用官方 bdpan CLI 操作网盘应用目录",
  "blender@public": "用操作电脑使用原生 Blender",
  "comfyui@public": "直连 ComfyUI HTTP API，支持自定义服务地址",
  "feishu@public": "操作飞书文档、表格、消息与日程",
  "github@public": "调用本机 gh CLI 查询与管理 GitHub 仓库",
  "notion@public": "读写 Notion 文档与数据库（需自配 MCP 或 CLI）",
  "opencli@public": "调用本机 opencli 命令行工具，执行结构化网站或脚本工作流",
};

export interface DesktopSlashShortcut {
  readonly id: string;
  readonly selector: string;
  readonly label: string;
  readonly insertLabel: string;
  readonly badge?: string;
  readonly brandIcon: DesktopPluginBrandIcon;
  readonly description: string;
}

/** 对齐原版 module-931790.js / module-913779.js 的 `/` 快捷操作分组。 */
export const DESKTOP_SLASH_SHORTCUTS: readonly DesktopSlashShortcut[] = [
  {
    id: "shortcut:computer-use",
    selector: COMPUTER_USE_SELECTOR,
    label: "电脑操控",
    insertLabel: "操作电脑",
    badge: "Beta",
    brandIcon: "PluginComputerUse",
    description: "操作本机软件、读取本地目录或执行受控命令",
  },
  {
    id: "shortcut:browser",
    selector: "browser@builtin",
    label: "Browser",
    insertLabel: "Browser",
    brandIcon: "PluginBrowser",
    description: "在网络中检索灵感参考图并下载到画布",
  },
  {
    id: "shortcut:chrome",
    selector: "chrome@builtin",
    label: "Chrome",
    insertLabel: "Chrome",
    brandIcon: "PluginChrome",
    description: "联动浏览器检索参考素材与灵感图",
  },
];

const PLUGIN_PREFS_STORAGE_KEY = "desktop-home:plugins:v1";
const COMFYUI_URL_STORAGE_KEY = "desktop-home:comfyui-url:v1";
export const DEFAULT_COMFYUI_BASE_URL = "http://127.0.0.1:8188";

export function normalizeComfyUiBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
}

export function readConfiguredComfyUiBaseUrl(): string | null {
  try {
    const raw = localStorage.getItem(COMFYUI_URL_STORAGE_KEY);
    return raw ? normalizeComfyUiBaseUrl(raw) : null;
  } catch {
    return null;
  }
}

export function readComfyUiBaseUrl(): string {
  return readConfiguredComfyUiBaseUrl() ?? DEFAULT_COMFYUI_BASE_URL;
}

export function writeComfyUiBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    try {
      localStorage.removeItem(COMFYUI_URL_STORAGE_KEY);
    } catch {
      // Ignore storage quota failures.
    }
    return DEFAULT_COMFYUI_BASE_URL;
  }
  const normalized = normalizeComfyUiBaseUrl(trimmed);
  if (!normalized) {
    throw new Error("请输入合法的 http:// 或 https:// 地址（不含账号密码、查询参数或 # 片段）");
  }
  try {
    localStorage.setItem(COMFYUI_URL_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage quota failures.
  }
  return normalized;
}

export function readDesktopPluginPreferences(): DesktopPluginPreferenceMap {
  try {
    const raw = localStorage.getItem(PLUGIN_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const next: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "boolean") next[key] = value;
    }
    return next;
  } catch {
    return {};
  }
}

export function writeDesktopPluginPreference(selector: string, enabled: boolean): DesktopPluginPreferenceMap {
  const next = { ...readDesktopPluginPreferences(), [selector]: enabled };
  try {
    localStorage.setItem(PLUGIN_PREFS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota failures; keep in-memory state.
  }
  return next;
}

export function isDesktopPluginEnabled(
  selector: string,
  prefs: DesktopPluginPreferenceMap,
): boolean {
  const saved = prefs[selector];
  return saved === undefined ? selector === COMPUTER_USE_SELECTOR : saved;
}

export function findDesktopPlugin(selector: string): DesktopPluginDefinition | undefined {
  return DESKTOP_PLUGIN_CATALOG.find((item) => item.selector === selector);
}

/** 对齐原版 module-786982.js 的 `M(label)`：`使用 ${label} 插件`。 */
export function formatDesktopPluginMentionText(label: string): string {
  const trimmed = label.trim();
  return trimmed ? `使用 ${trimmed} 插件` : "";
}

/** 对齐原版 module-407332.js 的 `pluginLocalAppPrefill`。 */
export function localAppPrefillText(name: string): string {
  return `请打开我本地的${name}，执行：`;
}

/** 对齐原版 module-407332.js 的 `pluginLocalAppNeedsSoftware` / `pluginLocalAppNeedsComputerUse`。 */
export function localAppMenuTooltip(name: string, computerUseReady: boolean): string {
  return computerUseReady
    ? `需在本机安装 ${name} 软件`
    : `需安装本地 ${name} 与「操作电脑」插件`;
}

export function installCommandForPlatform(install: DesktopPluginInstallMeta): string | null {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/Mac/i.test(ua) && install.macCommand) return install.macCommand;
  if (/Win/i.test(ua) && install.windowsCommand) return install.windowsCommand;
  return install.command ?? install.windowsCommand ?? install.macCommand ?? null;
}
