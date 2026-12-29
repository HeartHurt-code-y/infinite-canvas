"""Client for the desktop app's stateless JSON-only Streamable HTTP endpoint."""

import http.client
import json
import os
import re
import sys
from pathlib import Path

import click


def token_path():
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData/Local"))
    elif sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share"))
    return base / "com.infinitecanvas.desktop" / "canvas-mcp-token"


def rpc(method, params=None):
    try:
        token = token_path().read_text("utf-8").strip()
    except OSError:
        raise click.ClickException("无法读取本机令牌，请先启动无限画布。") from None
    if not re.fullmatch(r"[a-zA-Z0-9]{32,}", token):
        raise click.ClickException("本机令牌格式错误，请重新启动无限画布。")
    # Direct loopback only. Never proxy, follow a redirect, or retry a write.
    conn = http.client.HTTPConnection("127.0.0.1", 47823, timeout=48)
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method,
                       "params": params or {}}, ensure_ascii=False).encode()
    try:
        conn.request("POST", "/mcp/" + token, body, {
            "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
        })
        response = conn.getresponse()
        if response.status != 200:
            raise click.ClickException(f"画布服务返回 HTTP {response.status}，请核对应用版本和本机令牌。")
        message = json.loads(response.read())
        if not isinstance(message, dict) or message.get("id") != 1 or "result" not in message:
            raise click.ClickException("画布服务未返回有效结果，请核对当前状态。")
        return message["result"]
    except ConnectionRefusedError:
        raise click.ClickException("未连接到本机无限画布，请先启动桌面应用。") from None
    except (OSError, http.client.HTTPException, ValueError):
        raise click.ClickException("未收到有效的画布响应，结果未知。请先核对画布和任务，勿重复提交。") from None
    finally:
        conn.close()


def catalog():
    result = rpc("tools/list")
    return {tool["name"]: tool for tool in result["tools"] if tool["name"].startswith("canvas_")}


def call(name, args):
    result = rpc("tools/call", {"name": name, "arguments": args})
    text = result["content"][0]["text"]
    if result.get("isError"):
        raise click.ClickException(text)
    try:
        return json.loads(text)
    except ValueError:
        raise click.ClickException("画布返回的内容无法解析，请先核对实际操作结果。") from None
