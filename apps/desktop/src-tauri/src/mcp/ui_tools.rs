//! 实时 UI 面板控制 MCP 工具集（通过事件桥接前端聚焦面板 / 打开查看器与阅读器）。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::{INVALID_PARAMS, RpcError};
use super::tools::{
    ToolSpec, boolean, flatten, integer, object, opt_bool, opt_i64, opt_str, req_str, string,
};
use crate::AppState;
use crate::commands::shared::emit_hp_checked;

/// 只读工具（无）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "panel_focus",
            title: "聚焦或打开面板",
            description: "向前端派发 panel.focus 事件，切换到指定面板（可选同时切换界面层或浮动打开）。",
            write: true,
            schema: object(
                json!({
                    "panelId": string("目标面板 ID（如 media / music / player / blueprint）。"),
                    "floating": boolean("可选：面板未打开时是否以浮动窗口创建。"),
                    "layerKey": string("可选：先切换到的界面层 key。"),
                }),
                &["panelId"],
            ),
        },
        ToolSpec {
            name: "viewer_open",
            title: "在查看器中打开文件",
            description: "校验文件存在后，派发 viewer.open 事件选中文件并聚焦图像查看器或通用查看器。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("目标文件 ID。"),
                    "panelId": {
                        "type": "string",
                        "enum": ["imageviewer", "viewer"],
                        "description": "可选：目标查看器面板，默认 imageviewer。",
                    },
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "book_reader_open",
            title: "在图书阅读器中打开图书",
            description: "校验图书文件存在后，派发 bookreader.open 事件打开图书并可选跳转到指定页码或游标。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("图书文件 ID。"),
                    "pageIndex": integer("可选：目标页码（0-based）。"),
                    "cursor": string("可选：正文定位游标。"),
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "manga_reader_open",
            title: "在漫画阅读器中打开漫画",
            description: "校验漫画文件或目录行存在后，派发 mangareader.open 事件打开漫画并可选指定章节与页码。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("漫画文件或目录行 ID。"),
                    "chapterKey": string("可选：章节键。"),
                    "pageIndex": integer("可选：目标页码（0-based）。"),
                }),
                &["fileId"],
            ),
        },
    ]
}

/// 分发执行；非本模块工具返回 `None`。
pub(super) fn call(
    app: &tauri::AppHandle,
    repo_id: String,
    name: &str,
    args: &Value,
) -> Option<Result<Result<Value, String>, RpcError>> {
    let state = app.state::<AppState>();
    let res: Result<Result<Value, String>, RpcError> = match name {
        "panel_focus" => (|| {
            let panel_id = req_str(args, "panelId")?;
            let floating = opt_bool(args, "floating").unwrap_or(false);
            let layer_key = opt_str(args, "layerKey");
            let dispatched = emit_hp_checked(
                app,
                "panel.focus",
                json!({
                    "panelId": panel_id,
                    "floating": floating,
                    "layerKey": layer_key,
                }),
            );
            Ok(Ok(json!({ "dispatched": dispatched, "panelId": panel_id })))
        })(),
        "viewer_open" => (|| {
            let file_id = req_str(args, "fileId")?;
            let panel_id = opt_str(args, "panelId").unwrap_or_else(|| "imageviewer".to_string());
            if panel_id != "imageviewer" && panel_id != "viewer" {
                return Err(RpcError::new(
                    INVALID_PARAMS,
                    format!("panelId 只能是 imageviewer 或 viewer，收到: {panel_id}"),
                ));
            }
            if let Err(err) = flatten(crate::commands::file::file_metadata(
                repo_id.clone(),
                file_id.clone(),
                state,
            )) {
                return Ok(Err(err));
            }
            let dispatched = emit_hp_checked(
                app,
                "viewer.open",
                json!({
                    "repoId": repo_id,
                    "fileId": file_id,
                    "panelId": panel_id,
                }),
            );
            Ok(Ok(json!({
                "dispatched": dispatched,
                "fileId": file_id,
                "panelId": panel_id,
            })))
        })(),
        "book_reader_open" => (|| {
            let file_id = req_str(args, "fileId")?;
            if let Err(err) = flatten(crate::commands::file::file_metadata(
                repo_id.clone(),
                file_id.clone(),
                state,
            )) {
                return Ok(Err(err));
            }
            let page_index = opt_i64(args, "pageIndex");
            let cursor = opt_str(args, "cursor");
            let dispatched = emit_hp_checked(
                app,
                "bookreader.open",
                json!({
                    "repoId": repo_id,
                    "fileId": file_id,
                    "pageIndex": page_index,
                    "cursor": cursor,
                }),
            );
            Ok(Ok(json!({ "dispatched": dispatched, "fileId": file_id })))
        })(),
        "manga_reader_open" => (|| {
            let file_id = req_str(args, "fileId")?;
            if let Err(err) = flatten(crate::commands::file::file_metadata(
                repo_id.clone(),
                file_id.clone(),
                state,
            )) {
                return Ok(Err(err));
            }
            let chapter_key = opt_str(args, "chapterKey");
            let page_index = opt_i64(args, "pageIndex");
            let dispatched = emit_hp_checked(
                app,
                "mangareader.open",
                json!({
                    "repoId": repo_id,
                    "fileId": file_id,
                    "chapterKey": chapter_key,
                    "pageIndex": page_index,
                }),
            );
            Ok(Ok(json!({ "dispatched": dispatched, "fileId": file_id })))
        })(),
        _ => return None,
    };
    Some(res)
}
