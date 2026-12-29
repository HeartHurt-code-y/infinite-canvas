# 无限画布 CLI

通过运行中的无限画布操作项目、素材、节点、编辑器和生成任务。需要 Python 3.10 或更高版本，以及包含相应 MCP 工具的无限画布桌面版。使用 uv tool install ./agent-harness 在本地安装。

命令行默认进入交互模式。使用 capabilities --json 查看可用操作，使用 edit add --help 查看参数。所有命令都可带 --json 输出结构化结果，--dry-run 只生成计划。会话、保存、撤销和重做由桌面应用管理。

使用 ui inspect 查看实时面板和保存状态，使用 canvas read 获取真实画布存档。edit preview 打开应用自己的预览。当前不生成 CLI Hub 预览包。详细用法见 skills/SKILL.md。
