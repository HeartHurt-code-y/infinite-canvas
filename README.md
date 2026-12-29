# 无限画布

基于 Tauri 2、React 19、TypeScript 和 Bun 的桌面应用工程。

## 环境要求

- Bun 用于运行开发与发行脚本、安装依赖和构建前端，版本由 [package.json](package.json) 的 `packageManager` 固定
- Rust stable（项目会自动安装 `rustfmt` 与 `clippy` 组件）
- 对应操作系统的 [Tauri 前置依赖](https://v2.tauri.app/start/prerequisites/)
- Linux 文件对话框依赖系统的 XDG Desktop Portal 后端和 `zenity`。

## 开发

先安装 `packageManager` 固定的原生 Bun 版本，再进入仓库。 [Bun 官方安装说明](https://bun.com/docs/installation)

```sh
bun install --frozen-lockfile
bun run tauri:dev
```

`bun.lock` 锁定依赖版本，各个工作目录的依赖安装可复用 Bun 的全局包缓存。

用 `bun <文件路径>` 直接执行 `.ts` 或 `.tsx` 脚本。

Tiptap 和 Three.js 的版本在 `package.json` 的 `workspaces.catalogs` 管理。`bunfig.toml` 对新解析的版本保留 24 小时发布冷却期，安装脚本由 `trustedDependencies` 授权。

运行 `bun run tauri:dev:isolated` 可用独立的画布数据库、本地素材库、系统凭据和 WebView 存储调试。窗口标题会显示「隔离开发」。macOS 11–13 的隔离 WebView 存储在退出时清除。

`1420` 是默认开发端口。`bun run dev` 会复用该端口上已经正常运行的项目服务，遇到其他程序时会报告占用者。独立调试会话可设置 `CANVAS_DEV_PORT`，Bun 和 Tauri 会使用同一端口。

Windows 上，`bun run tauri:dev` 并行校验 FFmpeg 和启动 Bun 前端。两者就绪后立即启动 Tauri 的 Rust 开发流程。

修改 `bunfig.toml` 或 `scripts/frontend.ts` 后，先停掉常驻的开发服务器，再启动开发命令。

```sh
bun run dev:daemon:stop    # 停止常驻服务，可用 bun run dev:daemon:status 查看状态
```

后端的供应商配置、生成任务、持久化、结果保存、素材接口与 TOS 预签名服务契约见 [后端实现与接入说明](docs/backend-implementation.md)。

## 常用命令

| 命令                         | 用途                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `bun run dev`                   | 启动或复用 Bun 前端开发服务器，支持 React 和 CSS 热更新                         |
| `bun run dev:daemon`            | 以脱离作业树的方式常驻启动 dev server（`status` / `stop` 同前缀）               |
| `bun run tauri:dev`             | 启动完整桌面应用（自动预置 FFmpeg 引擎）                                        |
| `bun run build`                 | 类型检查并用 Bun 构建前端至 `dist/`                                             |
| `bun run preview`               | 通过 Bun 预览 `dist/`，默认端口为 4173                                          |
| `bun run tauri:build`           | 构建带完整本地引擎的离线安装包，有升级私钥时同时签名 updater 产物                |
| `bun run tauri:build:online`    | 构建 Windows / macOS 原生架构轻量联网版，媒体处理引擎随包内置，使用独立更新频道 |
| `bun run update:publish:online` | 校验轻量版构建凭证与签名，上传并逐字节验证后发布独立更新频道                    |
| `bun run tauri:build:offline`   | 构建内置 FFmpeg 引擎的 Windows 完整离线套件                                     |
| `bun run update:manifest`       | 根据指定版本的 updater 产物生成 `latest.json`                                  |
| `bun run typecheck`             | 用 `bun check` 检查 `tsconfig.json` 和 `tsconfig.node.json`                       |
| `bun run format`                | 使用 Prettier 格式化工程文件                                                    |
| `bun run check`                 | 执行前端格式、类型和设计令牌检查                                                |
| `bun run rust:check`            | 编译 Rust 代码（`cargo check`），CI 里也会跑这一步                              |
| `bun run codegen`               | 重新生成 Rust ↔ TypeScript 的类型绑定（`src/lib/bindings/`）                    |
| `bun run ffmpeg:prepare`        | 下载并预置内置 FFmpeg 引擎到 `src-tauri/resources/ffmpeg/`                      |
| `bun run macos:verify-bundle`   | 校验 macOS 产物签名与内置可执行文件签名                                         |

Windows x64 与 macOS Apple Silicon 提供轻量联网版。应用不再有按需下载的功能组件：日常媒体处理所需的 FFmpeg 随安装包内置，构建机仍须预先准备并校验 FFmpeg 并写入安装包资源。

Windows 完整离线套件的安装包内置 FFmpeg 引擎，无需联网即可完成全部媒体处理能力。macOS 联网版和完整版都通过 PKG 安装到「应用程序」。联网版通过独立的 `darwin-aarch64-online/latest.json` 频道分发签名更新归档和差分。目前仅构建 Apple Silicon。分发与校验流程见 `docs/integrations/macos-online-release.md`。

发行资源准备会精简运行时不需要的开发内容：引擎动态库与对应源码、许可证继续保留。完整性清单在精简后重新生成，程序须根据这些清单重新构建；不能手动删除资源后继续复用旧程序或旧签名清单。

## 合作版授权

饭众烟 AI 的「客户账户 → 画布授权」用于开通、停用和恢复。每家客户可使用同一份合作版安装包并输入自己的激活码。客户端在启动和运行中每 5 分钟校验，收到停用结果后进入只读。网络暂时不可用时，已签发的许可从上次校验起最多有效 24 小时。

部署授权接口时在饭众烟 AI 账本服务设置 `CANVAS_LICENSE_SIGNING_KEY`，值为 base64url 编码的 P-256 PKCS#8 私钥。构建机只需要对应的公钥和服务地址。

| 构建变量 | 值 |
| --- | --- |
| `IC_LICENSE_ORIGIN` | 授权接口的 HTTPS origin。调试构建可使用本机回环 HTTP 地址 |
| `IC_LICENSE_PUBLIC_KEY` | base64url 编码的 65 字节 P-256 未压缩公钥 |

开发使用 `bun run tauri:dev:partner`，发包使用 `bun run tauri:build:partner`。合作版使用独立的应用标识和数据目录，升级时安装新的合作版包。

## 凭据存储：默认明文文件

API Key / 素材库令牌 / TOS AK-SK 默认存放在**应用数据目录下的 JSON 文件**：

- macOS：`~/Library/Application Support/com.infinitecanvas.desktop/credentials.json`
- Windows：默认走系统凭据管理器（想统一成文件则设 `INFINITE_CANVAS_CREDENTIAL_BACKEND=file`）

原因是 macOS 钥匙串条目的访问控制绑定「创建它的那个应用」的代码签名身份，并且有**两道**独立的门：ACL 里的可信应用列表，以及一条按 `partition_id` 授权的条目。没有 Apple 签名证书时，进程的 partition id 是 `cdhash:<代码哈希>`，**每出一个新版本都会变**——即使自签证书能把第一道门稳住，第二道门依然会失配，于是每次升级都要用户输入一次登录钥匙串密码，且该门无法通过列出「未来版本的哈希」来预先放行。

因此这里直接不碰钥匙串：文件权限收窄到 0600（仅本用户可读写），**不弹任何密码框、不需要 Apple 证书、不需要管理员命令**。

**这是明确的取舍**：能读到该文件的进程就能读到全部密钥。App 内的密钥输入框本来也是明文显示（既定产品行为）。

- 换回系统凭据库：`INFINITE_CANVAS_CREDENTIAL_BACKEND=keyring`。
- 备份/迁移密钥：直接复制上面那个 JSON 文件。

### 排障时别混淆两种钥匙串故障

它们成因和修法都不同，`security(1)` 也把 partition list 描述为「ACL 之外的额外参数」：

| 条目所在                                              | 失效原因                                          | 修法                                                    |
| ----------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------- |
| 文件型登录钥匙串（`SecAccess` ACL，**本项目旧实现**） | designated requirement 失配 + partition list 失配 | 稳定签名身份 + 修 partition list                        |
| Data Protection keychain                              | entitlement / access group 变化                   | 保持 entitlement 稳定（`codesign -d --entitlements -`） |

另外注意：钥匙串弹的是**提示**，不是「永久读不到」。只有非交互路径下的 partition 失配才会硬失败（`errSecAuthFailed`，-25293）。

Apple 的 TN3127《Inside Code Signing: Requirements》描述了同一机制：ad-hoc 签名有 designated requirement，但绑定在那一份具体代码上，因此改了代码再运行会被再次索要授权。Apple 的首选解法是 data protection keychain，但那需要 provisioning profile（TN3137），没有开发者账号时不可用。

### 为什么不能「把 ACL 设成不再问密码」

因为 macOS 从 **10.13.1 起就不允许了**。Apple 文档（`SecACLCreateWithSimpleContents` / `SecACLSetContents` 两页同一段注释）明确写道：为增强安全性，系统**忽略 ACL 对象的 `promptSelector` 属性，并且在询问用户是否把某个 app 加入可信列表时总是索要钥匙串密码**。也就是说：

- 「请输入登录钥匙串密码」不是另一种对话框，而是与「拒绝 / 允许 / 始终允许」**并存**的一行；
- `-A`（allow all applications）里唯一还有作用的只是把应用列表置空；它清除 REQUIRE_PASSPHRASE 的那部分是历史遗留，在现代 macOS 上不生效；
- 因此**没有任何 ACL 开关（包括 `-A`）能免掉这个密码框**——唯一的杠杆是「不要把上面那两道门校验弄失配」。

补充一条相关事实：`始终允许` 需要系统能在磁盘上定位到该代码（`acl_keychain.cpp` 里 `remember && validation != errSecSecStaticCodeNotFound` 才记录授权），这正说明了**代码身份稳定**是授权能生效的前提。

> 诚实边界：Apple 文档说密码「总是」需要，但社区在个别更高版本上报告过不带密码句的对话框（VS Code / Azure Data Studio），无截图佐证。因此上面结论以 **securityd 机制**为准，不把对话框 UI 的细节当作已定论。

## macOS 打包：让所有人都能打开

凭据已不走钥匙串，所以**签名与「弹不弹密码框」无关**。签名只关系到**别人能不能打开你的包**：

- `bundle.macOS.signingIdentity` **未设置时 Tauri 整段跳过签名**（不打日志、不退回 ad-hoc）。未签名的 bundle 在 macOS 上被报成「**已损坏，无法打开**」，连绕过 Gatekeeper 的机会都没有。
- 本项目因此固定设 `"signingIdentity": "-"`（ad-hoc），保证**每次构建都得到签名自洽的 bundle**。有 Developer ID 证书时由 `APPLE_SIGNING_IDENTITY` 环境变量覆盖（该变量优先于配置，Tauri CLI 会读取）。
- Apple Silicon 上 **arm64 可执行文件必须有有效签名才会被执行**，否则被内核直接杀掉。

### 方案 A：没有 Apple 证书 —— 用户粘贴一条命令

**前提（重要）**：`bundle.macOS.signingIdentity` 必须是 `"-"`（本项目已配置）。不设它的话 Tauri 会**整段跳过签名**，产出的未签名 bundle 在 macOS 上会被报成「**已损坏，无法打开**」——这不是 Gatekeeper 的可绕过提示，而是 bundle 签名不自洽。设成 `"-"` 后 Tauri 会执行 **ad-hoc 签名**（`codesign -f -s -`），bundle 签名自洽，app 可以正常运行。

Apple Silicon 联网版从 `0.2.3` 起提供内置安装脚本的原生 PKG。将 PKG 下载到“下载”文件夹，在 Mac 终端执行一条命令：

```bash
sudo installer -pkg "$HOME/Downloads/无限画布_0.2.3_aarch64-online.pkg" -target /
```

系统安装器把应用放到 `/Applications`，自动执行包内的 `scripts/install-macos.sh` 安装逻辑，检验并保留已有代码签名、清除隔离属性，再复验签名。无需单独下载脚本，也无需手动拖拽应用。包未经 Apple 公证，双击包时可能被 Gatekeeper 拦截；上述终端安装方式仍须在真实 Mac 上通过本版安装验收后交付。

联网版 DMG 也内置同版 `install-macos.command` 和 `install-macos.sh`。打开 DMG 后，运行卷内安装入口即可完成复制和签名校验；入口会请求安装所需的管理员权限。DMG 是应用和脚本的容器，挂载本身不会自动执行脚本。

既有完整 DMG 的安装方式仍可使用：双击挂载 DMG，把「无限画布.app」拖进「应用程序」，然后在终端运行 app 内置脚本：

```bash
sudo bash "/Applications/无限画布.app/Contents/Resources/unlock-installed-macos-app.sh"
```

脚本随 DMG 中的 app 一起交付，无需另行下载。它先校验已安装 app 的签名，只移除该 app 的 `com.apple.quarantine`，再复验签名；完成后从「应用程序」打开即可。它不会覆盖或重新签名 app，因此不会改变包级差分更新所需的文件内容。

旧版 DMG 没有内置脚本时，仍可使用 `sudo xattr -dr com.apple.quarantine "/Applications/无限画布.app"` 解锁已安装、签名校验通过的 app。交付目录的 `helper/install-macos.sh`（源码为 `scripts/install-macos.sh`）及版本化公开脚本保留旧包兼容用途。新的 PKG/DMG 内置脚本先校验联网版来源签名，再安装应用；不重新签名可信联网包，不改变组件固定摘要。来源签名损坏时拒绝覆盖并提示重新下载。

**为什么 ad-hoc 是必须的**（网上「只需清 quarantine」的建议不完整）：Apple Silicon 上 **arm64 可执行文件必须有有效签名才能被内核执行**。没有 `signingIdentity: "-"` 时 Tauri 什么都不签，未签名的 bundle 甚至不给你绕过 Gatekeeper 的机会，直接报「已损坏」。

未公证的 DMG 需要用户对新安装的 app 执行一次解锁命令；如果日后重新从 DMG 安装，也需要对新副本重新执行。

### 方案 B：有 Apple 证书 —— 用户双击即可

要让**任何** Mac 双击就能打开，必须同时具备三样：

| 前置                                   | 作用                                                     | 缺失后果                     |
| -------------------------------------- | -------------------------------------------------------- | ---------------------------- |
| Apple Developer Program 会员（$99/年） | 签发 Developer ID 证书的前提                             | 无法签名，陌生人必须手动绕过 |
| **Developer ID Application** 证书      | 证明来源可信                                             | 提示「无法验证开发者」       |
| **公证（notarization）凭据**           | Apple 自 macOS 10.15 起要求 App Store 之外的软件必须公证 | 签名有效但仍被拦下           |

**只签名不公证是不够的**——这是最常见的误解：Developer ID 签名只解决「谁签的」，公证才解决「Apple 已检查过」。公证凭据两种任选：

- Apple ID：`APPLE_ID` + `APPLE_PASSWORD`（**App 专用密码**，不是账号密码）+ `APPLE_TEAM_ID`
- App Store Connect API Key（推荐，不受双重验证影响）：`APPLE_API_KEY` + `APPLE_API_ISSUER` + `APPLE_API_KEY_PATH`

macOS 联网版使用 GitHub Actions 的 `macOS Online Package` 手动工作流。选择 `arm64` 并启用 `publish` 后，上传经验证的 Apple Silicon PKG、签名更新归档、差分和安装指引。流程校验应用代码签名、版本、架构、更新签名和资源清单，并在原生 Mac 上实际安装 PKG，复验 `/Applications` 中的应用文件、权限、签名和隔离属性。没有 Developer ID 证书时应用使用 ad-hoc 签名。公开对象通过校验后切换独立的 `darwin-aarch64-online/latest.json` 清单。包未经 Apple 公证，首次安装可能被 Gatekeeper 拦截。

macOS 完整版更新继续使用 `codemagic.yaml` 的 `macos-package` 工作流；`updater_signing` 环境组需要 Tauri updater 私钥和 TOS 上传凭据。Apple 证书与公证凭据不是项目发布前提，缺少证书时使用 ad-hoc 签名。原 `.github/workflows/macos-package.yml` 手动工作流仅构建、暂存完整包。旧共享更新清单不再发布，各平台和联网版使用各自频道。

### 自检

- 自己开发用：把包留在本机即可，**不需要任何证书**。
- 方案 B 打包后运行 `bun run macos:verify-bundle "src-tauri/target/release/bundle/macos/无限画布.app"` 自检。
  它会跑 `spctl -a -t exec`（Finder 双击时 Gatekeeper 走的同一判定）与 `stapler validate`，
  所以**它就是「所有人能不能打开」的答案**；同时检查内置 FFmpeg 的签名。
- 方案 A 的脚本语法自检：`bash -n scripts/unlock-installed-macos-app.sh`；构建流水线还会核对 `.app` 和 DMG 中的脚本内容及应用签名。
- 当前 Codemagic 构建机为 `mac_mini_m2`；产物要求 macOS 11.0+（见 `tauri.conf.json` 的 `minimumSystemVersion`）。

## 应用内升级

客户**不必卸载重装**。新版本覆盖安装目录里的程序；画布、密钥、素材库在用户数据目录，升级不会清掉。

| 平台    | 已安装用户怎么升级                                                                                                          |
| ------- | --------------------------------------------------------------------------------------------------------------------------- |
| Windows | 直接运行新的安装包即可覆盖。NSIS（`.exe`）是自动更新用的包；WiX（`.msi`）靠固定 `upgradeCode` + **升高版本号** 做覆盖安装。 |
| macOS   | 旧版若在资源迁移阶段无法下载更新，使用同版离线 DMG 覆盖 `/Applications` 中的 `.app`；之后即可走应用内更新。                 |

应用启动后会静默检查更新；运行期间窗口可见且联网时每两分钟检查一次，窗口重新获得焦点或网络恢复时也会补查。发现新版本后自动准备资源、下载安装并重启应用；画布保存失败时停止安装并显示错误。设置页「应用升级」也可手动检查。

Windows 小型更新（slim/瘦包）机制已整体下线：它依赖「不把 FFmpeg 打进安装包、改由运行时下载功能组件」，而按需下载组件的功能已移除。现在所有 Windows 安装包都内置 FFmpeg 引擎，发版走常规完整安装包 + Tauri 签名更新。历史版本的过渡桥接记录见 `docs/integrations/windows-small-updates.md` 顶部说明。

当前已装的 `0.1.0` **还没有更新器**，需要装一次 `0.1.1`。从 `0.1.1` 起就可以在应用里直接升。

### 发版时开发者要做的

每次发版都升高 `package.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 的版本号并保持一致。签名私钥只放在本机被忽略的 `src-tauri/.updater-key` 或 CI 密钥环境变量中，上传凭据只使用 `TOS_ACCESS_KEY` / `TOS_SECRET_KEY`。Mac Codemagic 工作流通过产物校验后只发布 macOS 平台清单，触发前须确认源码提交。Windows 发布前须在本地构建并验签同版完整 NSIS；轻量联网版的完整命令、平台通道和回滚要求见 [Windows 发版与轻量联网版](docs/integrations/windows-small-updates.md)。

## 系统访问能力

此工程按初始化要求使用有意开放的 Tauri 能力配置。`full-access` 能力作用于所有桌面窗口、WebView 以及 HTTP/HTTPS 远程页面，并启用文件系统、Shell、HTTP、进程、操作系统、剪贴板、对话框、全局快捷键、通知、日志、持久化存储、上传、WebSocket 和打开器插件。

Shell 插件提供以下无参数限制的命令别名：`cmd`、`powershell`、`pwsh`、`sh`、`bash`、`zsh`。前端可通过这些系统命令解释器执行任意可用命令。文件系统和资源协议范围均为 `**`，CSP 已关闭，Tauri 全局 API 与发布版开发者工具均已启用。

权限配置位于 `src-tauri/capabilities/full-access.json`。这是高风险配置，只适合明确需要完全本机权限且完全信任所有加载内容的应用。

## 目录结构

```text
src/                         React + TypeScript 前端
src-tauri/src/backend/       Rust 业务后端、SQLite、供应商与本地结果模块
src-tauri/src/lib.rs         Tauri 应用入口、后端初始化与命令注册
src-tauri/capabilities/      Tauri 2 权限能力
src-tauri/tauri.conf.json    应用、窗口、构建与安全配置
```
