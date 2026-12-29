//! 编辑器操作只交给主窗口中的活跃会话。MCP 在独立请求线程等待，不阻塞 UI。
use std::sync::{Mutex, mpsc};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde_json::{Map, Value, json};
use tauri::{AppHandle, Emitter as _, Listener as _, Manager as _};

use super::{BackendState, required_string, required_u64, uuid_hex};
use crate::backend::types::LocalAssetListQuery;

static IN_FLIGHT: Mutex<()> = Mutex::new(());
static READY: AtomicBool = AtomicBool::new(false);

pub(super) fn watch_ready(app: &AppHandle) {
    app.listen("canvas-mcp-ready", |event| {
        READY.store(event.payload() == "true", Ordering::Release);
    });
}

pub(super) fn definitions() -> [Value; 5] {
    let id = json!({"type":"string","minLength":1});
    let revision = json!({"type":"integer","minimum":0});
    let coordinate = json!({"type":"number","minimum":-1000000,"maximum":1000000});
    let strings = json!({"type":"array","items":id,"maxItems":256});
    let asset_ids = json!({"type":"array","items":id,"minItems":1,"maxItems":15,"uniqueItems":true,"description":"使用 canvas_assets 返回的本地素材 id，按传入顺序放置或引用。"});
    [
        json!({
            "name":"canvas_assets",
            "description":"只读分页搜索本地素材库，返回素材 ID、名称、媒体类型、大小、分组和标签列表。可用 canvasId 限定项目，uploadedOnly 限定上传记录。已有素材无需重新导入。",
            "annotations":{"readOnlyHint":true},
            "inputSchema":{"type":"object","properties":{
                "canvasId":id,"name":id,"groupId":id,"tag":id,
                "mediaType":{"type":"string","enum":["image","video","audio"]},
                "oldestFirst":{"type":"boolean"},"uploadedOnly":{"type":"boolean"},
                "page":{"type":"integer","minimum":1},"pageSize":{"type":"integer","minimum":1,"maximum":100}
            },"additionalProperties":false}
        }),
        json!({
            "name":"canvas_open",
            "description":"在无限画布桌面主窗口打开已有画布，保留上一张的待保存编辑。先用 canvas_list 找 id。打开后 canvas_inspect 查看就绪状态。",
            "inputSchema":{"type":"object","properties":{"canvasId":id},"required":["canvasId"],"additionalProperties":false}
        }),
        json!({
            "name":"canvas_inspect",
            "description":"只读。获取当前画布、revision、选区、视口、节点类型、任务和界面控件（含菜单、弹窗、工具栏、编辑器、错误提示）。query 按控件名筛选，nodeKey 限定节点，offset 翻页。控件 ref 仅本次快照有效。完整存档用 canvas_read。",
            "annotations":{"readOnlyHint":true},
            "inputSchema":{"type":"object","properties":{
                "canvasId":id,"query":{"type":"string"},"nodeKey":id,
                "offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":200}
            },"additionalProperties":false}
        }),
        json!({
            "name":"canvas_edit",
            "description":"在已打开的画布调用真实编辑命令。add 用 kind，import 用 paths（本机素材绝对路径），可指定中心 x/y。select 用 nodeKeys 或 groupId；group、storyboard、copy、duplicate、delete、export、ungroup 作用于当前选区。edit、focus、preview、move、rename、prompt 用 nodeKey。connect 用 fromKey/toKey；reorder 用 nodeKey 和 fromKey/toKey；disconnect 用 edgeId。viewport 的 zoom 为百分比，x/y 为平移。删除、导出需 confirmed=true。返回最新 revision，面板控件用 canvas_inspect 查看。",
            "inputSchema":{"type":"object","properties":{
                "canvasId":id,"expectedRevision":revision,
                "action":{"type":"string","enum":[
                    "add","import","select","focus","edit","preview","rename","prompt","move","connect","disconnect","reorder",
                    "group","ungroup","storyboard","copy","paste","duplicate","delete","export","undo","redo","arrange","fit","viewport",
                    "search","assets","tools","history","renameCanvas","duplicateCanvas","save",
                    "nodeMenu","selectEdge","groupLayout","renameGroup","archive","saveToLibrary",
                    "placeAssets","createAssetGroup","moveAssets","deleteAssetGroup"
                ]},
                "kind":{"type":"string","enum":["text","image","video","audio","video_clip","director","shot_breakdown","video_switch","screenplay","screenplay_legacy"]},
                "nodeKey":id,"nodeKeys":strings,"groupId":id,"edgeId":id,"fromKey":id,"toKey":id,
                "x":coordinate,"y":coordinate,"zoom":{"type":"number","exclusiveMinimum":0},
                "paths":strings,"assetIds":asset_ids,"text":{"type":"string","description":"prompt 的正文或 rename/renameGroup/renameCanvas/createAssetGroup 的名称"},
                "layout":{"type":"string","enum":["grid","horizontal","vertical"],"description":"groupLayout 需要 groupId 和 layout"},
                "targetPath":{"type":"string","description":"archive 导出选区内素材和产物。需 confirmed=true，指定新 ZIP 的绝对路径，禁止覆盖。"},
                "confirmed":{"type":"boolean"}
            },"required":["canvasId","expectedRevision","action"],"additionalProperties":false}
        }),
        json!({
            "name":"canvas_interact",
            "description":"操作 canvas_inspect 返回的一个实时控件。fill 替换正文或设置输入值，key 派发按键，scroll 的 x/y 是滚动增量，drag 从控件内 x/y 到 toX/toY（相对控件左上角的 CSS 像素）。提交生成/外部处理须明确授权并传 confirmCost=true，删除、上传、导出须 confirmed=true。每次操作后重新 inspect。已送达不代表异步任务成功，超时禁止直接重试。",
            "inputSchema":{"type":"object","properties":{
                "canvasId":id,"expectedRevision":revision,"ref":id,
                "action":{"type":"string","enum":["click","doubleClick","contextMenu","hover","focus","blur","fill","key","scroll","drag","attach"]},
                "paths":{"type":"array","items":id,"minItems":1,"maxItems":15,"description":"仅 attach。对 inspect 返回带 accepts 的上传按钮，传本地文件绝对路径或 assetIds，需 confirmed=true，不会提交生成。"},
                "assetIds":asset_ids,
                "text":{"type":"string","description":"fill 的内容或 key 的键名，如 Escape、Enter、ArrowDown"},
                "ctrl":{"type":"boolean"},"alt":{"type":"boolean"},"shift":{"type":"boolean"},
                "x":coordinate,"y":coordinate,"toX":coordinate,"toY":coordinate,
                "confirmed":{"type":"boolean"},"confirmCost":{"type":"boolean"}
            },"required":["canvasId","expectedRevision","ref","action"],"additionalProperties":false}
        }),
    ]
}

pub(super) fn list_assets(app: &AppHandle, args: &Map<String, Value>) -> Result<Value, String> {
    let mut query: LocalAssetListQuery = serde_json::from_value(Value::Object(args.clone()))
        .map_err(|e| format!("素材查询参数错误：{e}"))?;
    if query.page == Some(0) || !(1..=100).contains(&query.page_size.unwrap_or(30)) {
        return Err("page 从 1 开始，pageSize 需在 1 到 100 之间。".into());
    }
    query.page_size.get_or_insert(30);
    let state = app.state::<BackendState>();
    let page = state.local_base64_assets.list(Some(query)).map_err(|e| e.to_string())?;
    let groups = state.local_base64_assets.list_groups().map_err(|e| e.to_string())?;
    let tags = state.storage.list_local_asset_tags(None).map_err(|e| e.to_string())?;
    let items: Vec<_> = page.items.into_iter().map(|asset| json!({
        "id":asset.id,"name":asset.name,"mediaType":asset.media_type,"mimeType":asset.mime_type,
        "byteSize":asset.byte_size,"groupId":asset.group_id,"createdAt":asset.created_at
    })).collect();
    Ok(json!({"items":items,"total":page.total,"page":page.page,"pageSize":page.page_size,
        "kindTotals":page.kind_totals,"groups":groups,"tags":tags}))
}

pub(super) fn dispatch(app: &AppHandle, tool: &str, args: &Map<String, Value>) -> Result<Value, String> {
    if !READY.load(Ordering::Acquire) {
        if tool == "canvas_inspect" {
            return Ok(json!({"ready":false, "editorLoading":true, "canvasId":null}));
        }
        return Err("主窗口正在加载，未执行操作。请等待 canvas_inspect 不再返回 editorLoading 后再操作。".into());
    }
    if tool != "canvas_inspect" {
        required_string(args, "canvasId")?;
    }
    if matches!(tool, "canvas_edit" | "canvas_interact") {
        required_string(args, "action")?;
        required_u64(args, "expectedRevision")?;
    }
    let _guard = IN_FLIGHT.try_lock().map_err(|_| "编辑器仍在处理上一条命令，请等待后重新查看。")?;
    let mut args = args.clone();
    if args.contains_key("localAssets") {
        return Err("请用 assetIds 指定本地素材。".into());
    }
    // 只把本机素材库查到的记录送进编辑器，不接受调用方提供的预览地址。
    if let Some(value) = args.remove("assetIds") {
        let ids = value.as_array().filter(|ids| (1..=15).contains(&ids.len()))
            .ok_or("assetIds 必须包含 1 到 15 个素材 ID。")?;
        let state = app.state::<BackendState>();
        let mut seen = std::collections::HashSet::new();
        let mut records = Vec::with_capacity(ids.len());
        for id in ids {
            let id = id.as_str().filter(|s| s.starts_with("local-b64-") && seen.insert(*s))
                .ok_or("请使用不重复的本地素材 ID。")?;
            records.push(state.local_base64_assets.get_by_id(id).map_err(|e| e.to_string())?);
        }
        args.insert("localAssets".into(), json!(records));
    }
    let reply = format!("canvas-mcp-reply-{}", uuid_hex());
    let (tx, rx) = mpsc::sync_channel(1);
    let listener = app.once(reply.clone(), move |event| {
        let _ = tx.send(serde_json::from_str::<Value>(event.payload()));
    });
    let response = app.emit_to(crate::MAIN_WINDOW_LABEL, "canvas-mcp-editor",
        json!({"tool":tool,"args":args,"reply":reply,"sentAt":super::now_ms()}))
        .map_err(|e| format!("无法联系主窗口：{e}"))
        .and_then(|_| rx.recv_timeout(Duration::from_secs(40))
            .map_err(|_| "主窗口未及时响应，操作结果未知。请先 canvas_inspect 或 canvas_read 核实，勿重复提交。".to_string()));
    app.unlisten(listener);
    let mut result = response?.map_err(|_| "编辑器响应格式错误。")?;
    if let Some(error) = result["error"].as_str() {
        return Err(error.to_string());
    }
    Ok(result["value"].take())
}
