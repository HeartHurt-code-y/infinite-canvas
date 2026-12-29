"""Project the app's tools and editor actions onto Click commands."""

import json
import re
import click

from ..utils.infinite_canvas_backend import call, catalog


GROUPS = {
    "canvas": {"list": "list", "create": "create", "read": "read", "open": "open"},
    "assets": {"list": "assets"},
    "node": {"add-prompt": "add_prompt_node", "set-prompt": "set_prompt",
             "add-generator": "add_generation_node", "update": "update_node",
             "remove": "remove_node", "connect": "connect_nodes", "disconnect": "disconnect_edge"},
    "model": {"list": "list_models", "schema": "get_model_schema", "set": "set_model_config"},
    "task": {"generate": "generate", "status": "generation_status"},
    "edit": {},
    "ui": {"inspect": "inspect"},
}

# Narrow shared action schemas to the inputs consumed by that action.
EDIT = {
    "add": "kind x y", "import": "paths x y", "placeAssets": "assetIds",
    "createAssetGroup": "text", "moveAssets": "assetIds groupId",
    "deleteAssetGroup": "groupId confirmed", "select": "nodeKeys nodeKey groupId",
    "move": "nodeKey x y", "rename": "nodeKey text", "prompt": "nodeKey text",
    "connect": "fromKey toKey", "reorder": "nodeKey fromKey toKey",
    "disconnect": "edgeId", "selectEdge": "edgeId", "paste": "x y",
    "renameGroup": "groupId text", "groupLayout": "groupId layout",
    "viewport": "x y zoom", "renameCanvas": "text", "archive": "targetPath confirmed",
    **dict.fromkeys(("focus", "edit", "preview", "nodeMenu"), "nodeKey"),
    **dict.fromkeys(("export", "delete", "saveToLibrary"), "confirmed"),
    **dict.fromkeys(("group", "ungroup", "storyboard", "copy", "duplicate", "undo", "redo",
                     "fit", "arrange", "assets", "tools", "history", "save", "search", "duplicateCanvas"), ""),
}


def slug(name):
    return re.sub(r"(?<!^)([A-Z])", r"-\1", name).replace("_", "-").lower()


def routes(group, tools):
    mapped = {alias: ("canvas_" + suffix, None) for alias, suffix in GROUPS[group].items()
              if "canvas_" + suffix in tools}
    tool = {"edit": "canvas_edit", "ui": "canvas_interact"}.get(group)
    if tool in tools:
        for action in tools[tool]["inputSchema"]["properties"]["action"]["enum"]:
            mapped[slug(action)] = (tool, action)
    return mapped


def json_object(raw):
    try:
        value = json.loads(raw)
    except ValueError:
        raise click.BadParameter("请输入 JSON 对象。") from None
    if not isinstance(value, dict):
        raise click.BadParameter("请输入 JSON 对象。")
    return value


def option(key, field, required):
    typ = field.get("type")
    flags = ["--" + slug(key), key]
    opts = {"required": required, "help": field.get("description")}
    if "enum" in field:
        opts["type"] = click.Choice(field["enum"])
    elif typ == "array":
        opts.update(multiple=True, help="可重复提供此选项，按输入顺序处理。")
    elif typ == "object":
        opts["type"] = json_object
    elif typ == "boolean":
        opts.update(is_flag=True, default=None)
    elif typ in ("integer", "number"):
        ctor = click.IntRange if typ == "integer" else click.FloatRange
        opts["type"] = ctor(min=field.get("minimum"), max=field.get("maximum"))
    return click.Option(flags, **opts)


def build_command(alias, tool, action):
    schema = tool["inputSchema"]
    name = tool["name"]
    fields = dict(schema["properties"])
    required = set(schema.get("required", []))
    if action is not None:
        fields.pop("action")
    if name == "canvas_edit" and action in EDIT:
        include = required.union(EDIT[action].split())
        fields = {k: f for k, f in fields.items() if k in include}
        if action not in ("select", "paste", "viewport"):
            required.update(set(fields) - {"x", "y", "confirmed"})
        if action == "move":
            required.update(("x", "y"))
    if name == "canvas_interact" and action != "attach":
        fields.pop("paths", None)
        fields.pop("assetIds", None)
    if name == "canvas_generate":
        fields["confirmCost"] = {"type": "boolean", "description": "明确授权本次真实生成。"}
    if name == "canvas_remove_node":
        fields["confirmed"] = {"type": "boolean", "description": "确认删除节点。"}

    @click.pass_context
    def invoke(ctx, **values):
        args = {k: list(v) if isinstance(v, tuple) else v
                for k, v in values.items() if v is not None and v != ()}
        if action is not None:
            args["action"] = action
        if name == "canvas_generate" and not args.pop("confirmCost", False) and not ctx.obj["dry"]:
            raise click.UsageError("提交可能计费，请在用户授权后加 --confirm-cost。")
        if name == "canvas_remove_node" and not args.pop("confirmed", False) and not ctx.obj["dry"]:
            raise click.UsageError("删除节点需要 --confirmed。")
        if action == "attach" and bool(args.get("paths")) == bool(args.get("assetIds")):
            raise click.UsageError("请选择 --paths 或 --asset-ids。")
        if ctx.obj["dry"]:
            return {"dryRun": True, "tool": name, "arguments": args}
        return call(name, args)

    params = [option(k, f, k in required) for k, f in fields.items()]
    return click.Command(alias, callback=invoke, params=params, help=tool["description"])


class LiveGroup(click.Group):
    def commands_for(self, ctx):
        if "tools" not in ctx.obj:
            ctx.obj["tools"] = catalog()
        return routes(self.name, ctx.obj["tools"])

    def list_commands(self, ctx):
        return sorted(self.commands_for(ctx))

    def get_command(self, ctx, name):
        route = self.commands_for(ctx).get(name)
        if route:
            tool, action = route
            return build_command(name, ctx.obj["tools"][tool], action)
        return None
