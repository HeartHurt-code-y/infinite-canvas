# Infinite Canvas Mobile (`mobile/`)

独立隔离的移动端（Android + iOS）工程与逆向研究工作区，**不修改根目录桌面端任何进行中的文件**。

目标：在已获授权的前提下，基于 **REA (`rea@6.7.0`)** 与 **Craft Anything (`v0.6.1`, Deep Mode)** 逐像素复刻 **LibTV APP (`com.liblib.libtv`, iOS `id6776507720`)** 的全部核心界面与交互，并将底层 API 生成、云端/本地素材库、TOS 暂存与模型配置全部接入本项目自有后端体系。

## 目录结构

```text
mobile/
  artifacts/
    apk/                  # 放入 com.liblib.libtv 的 .apk（或通过 ADB 拉取）
    ipa/                  # 放入解密后的 .ipa（可选，用于 iOS 资源/Storyboard 核对）
    screenshots/
      appstore/           # 已拉取的官方 LibTV iPhone (5) + iPad (5) 高清商店截图
      live/               # 真机运行截屏（用于像素级 Diff 比对）
  study/                  # REA 与 Craft Anything 输出的证据包与技术栈分析摘要
  scripts/
    check-toolchain.mjs   # 一键体检：检查 Craft Anything + WSL REA 移动端全部引擎
    rea-mobile.mjs        # WSL REA 6.7.0 包装器（自动加载 JDK21 / JADX-MCP / apktool / adb / wakaru）
    craft.mjs             # Craft Anything CLI 包装器
    pull-libtv-adb.mjs    # 从 USB 连接的安卓手机拉取 com.liblib.libtv 全套 APK
    study-apk.mjs         # 一键执行 APK 双引擎（Craft Anything + REA）深度剖析并生成摘要
    study-ipa.mjs         # 一键执行 IPA 双引擎剖析
  docs/
    engineering-plan.md   # 完整工程规划：UI 拆解、配置映射、技术栈决策树、双端构建与验证方案
```

## 快速开始

### 1. 检查双引擎工具链状态

```powershell
cd mobile
bun run check:toolchain
```

### 2. 放入目标安装包（二选一）

- **方式 A（推荐，直接拖入）**：将获取到的 LibTV 安装包放到 `mobile/artifacts/apk/`（如 `base.apk` 或官方完整 `.apk`）；如有 iOS 解密包放入 `mobile/artifacts/ipa/`。
- **方式 B（安卓真机 ADB 拉取）**：手机安装 LibTV、开启 USB 调试并连接电脑后执行：

```powershell
cd mobile
bun run pull:adb
```

### 3. 运行 Stage 1 深度剖析（REA + Craft Anything）

```powershell
cd mobile
bun run study:apk
# 可选：若已放入 .ipa
bun run study:ipa
```

执行完成后，查看生成的 `mobile/study/apk-<name>/STUDY-SUMMARY.md` 与 JSON 证据文件，确认原版无限画布的真实渲染底层（RN Skia / WebView / Native），再按 `docs/engineering-plan.md` 中的决策矩阵锁定移动端技术栈并启动 `mobile/app/` 工程构建。
