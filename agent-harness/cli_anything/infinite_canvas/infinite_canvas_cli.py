"""CLI-Anything for Infinite Canvas."""
import json
import os
import shlex
import sys

import click

from .core.commands import GROUPS, LiveGroup, routes
from .utils.infinite_canvas_backend import catalog
from .utils.repl_skin import ReplSkin


@click.group(invoke_without_command=True)
@click.option("--json", "as_json", is_flag=True, help="输出单个 JSON 结果。")
@click.option("--dry-run", is_flag=True, help="仅检查命令并显示计划，不发送操作。")
@click.version_option(package_name="cli-anything-infinite-canvas")
@click.pass_context
def cli(ctx, as_json, dry_run):
    """操作正在运行的无限画布。无子命令时进入交互模式。"""
    ctx.obj = {"dry": dry_run}
    if ctx.invoked_subcommand is None:
        if as_json or not sys.stdin.isatty():
            raise click.UsageError("请提供命令，例如 capabilities。")
        repl(dry_run)


@cli.command()
def capabilities():
    """列出当前服务实际提供的工具、编辑和控件操作。"""
    tools = catalog()
    commands = {group: sorted(routes(group, tools)) for group in GROUPS}
    return {"tools": sorted(tools), "commands": commands}


for group, description in {
    "canvas": "列出、创建、读取、打开画布。",
    "assets": "分页搜索本地素材库。",
    "edit": "活动画布命令，包含撤销、重做、素材和 ZIP 导出。",
    "ui": "查看控件、填入内容、操作面板、添加附件。",
    "node": "通过存档接口修改节点和连线。",
    "model": "查询和配置模型。",
    "task": "提交明确授权的生成任务或查询状态。",
}.items():
    cli.add_command(LiveGroup(group, help=description))


def execute(argv):
    # Support both root and trailing flags. Keep an explicit -- boundary intact.
    flags = []
    args = []
    for arg in argv:
        if arg in ("--json", "--dry-run") and "--" not in args:
            if arg not in flags:
                flags.append(arg)
        else:
            args.append(arg)
    as_json = "--json" in flags
    try:
        result = cli.main(args=flags + args, prog_name="cli-anything-infinite-canvas", standalone_mode=False)
    except click.ClickException as error:
        if as_json:
            click.echo(json.dumps({"error": error.format_message()}, ensure_ascii=False))
        else:
            error.show()
        return error.exit_code
    if result is not None and not isinstance(result, int):
        click.echo(json.dumps(result, ensure_ascii=False, indent=None if as_json else 2))
    return 0


def repl(dry_run):
    skin = ReplSkin("infinite_canvas", version="2.7.1", history_file=os.devnull)
    skin.skill_install_cmd = "uv tool install ./agent-harness"
    skin.print_banner()
    while True:
        try:
            line = skin.get_input(None, context="dry-run" if dry_run else "")
            if line in ("exit", "quit"):
                break
            if not line:
                continue
            args = shlex.split(line) if line != "help" else ["--help"]
            if args:
                execute((["--dry-run"] if dry_run else []) + args)
        except ValueError as error:
            skin.error(str(error))
        except (EOFError, KeyboardInterrupt):
            break
    skin.print_goodbye()


def main():
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8")
    sys.exit(execute(sys.argv[1:]))
