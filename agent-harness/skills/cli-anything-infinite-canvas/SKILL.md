---
name: "cli-anything-infinite-canvas"
description: "Command-line interface for Infinite Canvas - 通过运行中的无限画布操作项目、素材、节点、编辑器和生成任务。需要 Python 3.10 或更高版本，以及包含相应 MCP 工具的无限画布桌面版。使用 uv tool install ./agent-..."
---

# cli-anything-infinite-canvas

通过运行中的无限画布操作项目、素材、节点、编辑器和生成任务。需要 Python 3.10 或更高版本，以及包含相应 MCP 工具的无限画布桌面版。使用 uv tool install ./agent-harness 在本地安装。

## Installation

This CLI is installed as part of the cli-anything-infinite_canvas package:

```bash
pip install cli-anything-infinite_canvas
```

**Prerequisites:**
- Python 3.10+
- Infinite Canvas must be installed on your system

## Usage

### Basic Commands

```bash
# Show help
cli-anything-infinite_canvas --help

# Start interactive REPL mode
cli-anything-infinite_canvas

# Create a new project
cli-anything-infinite_canvas project new -o project.json

# Run with JSON output (for agent consumption)
cli-anything-infinite_canvas --json project info -p project.json
```

## Command Groups

### Cli

操作正在运行的无限画布。无子命令时进入交互模式。

| Command | Description |
|---------|-------------|
| `capabilities` | 列出当前服务实际提供的工具、编辑和控件操作。 |

## Examples

### Create a New Project

Create a new infinite_canvas project file.

```bash
cli-anything-infinite_canvas project new -o myproject.json
# Or with JSON output for programmatic use
cli-anything-infinite_canvas --json project new -o myproject.json
```

### Interactive REPL Session

Start an interactive session with undo/redo support.

```bash
cli-anything-infinite_canvas
# Enter commands interactively
# Use 'help' to see available commands
# Use 'undo' and 'redo' for history navigation
```

## For AI Agents

When using this CLI programmatically:

1. **Always use `--json` flag** for parseable output
2. **Check return codes** - 0 for success, non-zero for errors
3. **Parse stderr** for error messages on failure
4. **Use absolute paths** for all file operations
5. **Verify outputs exist** after export operations

## Version

2.7.1