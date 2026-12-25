//! 文件、评分与颜色 MCP 工具集。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::RpcError;
use super::tools::{
    ToolSpec, block_on_async, block_on_async_unit, boolean, flatten, flatten_unit, integer, object,
    opt_i64, opt_str, opt_str_list, req_bool, req_i64, req_str, req_str_list, string, string_array,
    to_json,
};
use crate::AppState;

/// 构造 `file.query` 过滤参数（`FileQueryFilterArgs` 字段私有，走 serde JSON 构造）。
pub(super) fn query_filter(
    args: &Value,
) -> Result<Option<crate::commands::file::FileQueryFilterArgs>, String> {
    let mut obj = serde_json::Map::new();
    for key in ["mediaTypes", "sourceId", "dirPrefix"] {
        if let Some(value) = args.get(key)
            && !value.is_null()
        {
            obj.insert(key.to_string(), value.clone());
        }
    }
    if obj.is_empty() {
        return Ok(None);
    }
    serde_json::from_value(Value::Object(obj))
        .map(Some)
        .map_err(|e| format!("查询条件不合法: {e}"))
}

/// 只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "file_query",
            title: "查询文件",
            description: "按媒体类型 / 媒体源 / 目录前缀筛选当前仓库的已索引文件，游标分页。返回 items 与 nextCursor（把 nextCursor 原样回传即可续页，null 表示末页）。",
            write: false,
            schema: object(
                json!({
                    "mediaTypes": {
                        "type": "array",
                        "items": {
                            "type": "string",
                            "enum": ["image", "video", "audio", "text", "pdf", "program", "archive", "folder"]
                        },
                        "description": "媒体类型集合；缺省或空数组表示不筛。",
                    },
                    "sourceId": string("只查某个媒体源（source_list 里的 id）。"),
                    "dirPrefix": string("只查某个目录前缀，例如 \"2024/旅行\"。"),
                    "cursor": string("上一页返回的 nextCursor，原样回传。"),
                    "limit": integer("页大小，缺省 200，上限 1000。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "file_metadata",
            title: "文件详情",
            description: "返回单个文件的完整索引信息：相对路径、媒体类型、标记、内容哈希、大小、修改时间、校验状态、ffprobe 媒体信息与 EXIF。",
            write: false,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "file_path",
            title: "文件绝对路径",
            description: "把文件 ID 解析成本机绝对路径（媒体源本地路径 + 相对路径）。给需要直接读盘或交给其它工具的场合用。",
            write: false,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "rating_get",
            title: "读取文件评分",
            description: "读取单个文件的评分（0–5，未评分返回 null）。",
            write: false,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "rating_batch",
            title: "批量读取评分",
            description: "批量查询一组文件的评分映射（仅包含已评分项）。",
            write: false,
            schema: object(
                json!({ "fileIds": string_array("文件 ID 列表。") }),
                &["fileIds"],
            ),
        },
        ToolSpec {
            name: "color_get",
            title: "读取文件色板",
            description: "读取单个文件已提取或手动设置的主色板 JSON 字符串（未提取返回 null）。",
            write: false,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
    ]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "file_rename",
            title: "重命名文件",
            description: "在磁盘与索引中同时重命名单个文件（程序目录行会被拒绝）。高危操作。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("文件 ID。"),
                    "newName": string("新的裸文件名（不得含路径分隔符）。"),
                }),
                &["fileId", "newName"],
            ),
        },
        ToolSpec {
            name: "file_trash",
            title: "移入回收站",
            description: "批量将文件移入系统回收站并从索引移除（程序目录行会被拒绝）。高危操作。",
            write: true,
            schema: object(
                json!({ "fileIds": string_array("要删除的文件 ID 列表。") }),
                &["fileIds"],
            ),
        },
        ToolSpec {
            name: "file_set_marks",
            title: "批量设置文件标记",
            description: "为一组文件添加或移除标记（如 manga / book / favorite 等）。",
            write: true,
            schema: object(
                json!({
                    "fileIds": string_array("文件 ID 列表。"),
                    "add": string_array("可选：要添加的标记列表。"),
                    "remove": string_array("可选：要移除的标记列表。"),
                }),
                &["fileIds"],
            ),
        },
        ToolSpec {
            name: "file_mark_folder",
            title: "标记文件夹",
            description: "为源内任意文件夹添加或取消标记（如 manga），enabled=true 时自动确保文件夹索引行存在。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "relativePath": string("相对于媒体源根目录的文件夹路径。"),
                    "mark": string("标记名，例如 \"manga\"。"),
                    "enabled": boolean("true 为添加，false 为取消。"),
                }),
                &["sourceId", "relativePath", "mark", "enabled"],
            ),
        },
        ToolSpec {
            name: "file_purge_mark",
            title: "清除全库某标记",
            description: "从当前仓库全部文件上移除指定标记，返回受影响行数。",
            write: true,
            schema: object(json!({ "mark": string("要清除的标记名。") }), &["mark"]),
        },
        ToolSpec {
            name: "file_copy",
            title: "复制文件",
            description: "将文件批量复制到目标媒体源或子目录下并同步索引。高危操作。",
            write: true,
            schema: object(
                json!({
                    "fileIds": string_array("源文件 ID 列表。"),
                    "targetSourceId": string("目标媒体源 ID。"),
                    "targetPath": string("可选：目标媒体源下的相对目录路径。"),
                }),
                &["fileIds", "targetSourceId"],
            ),
        },
        ToolSpec {
            name: "file_move",
            title: "移动文件",
            description: "将文件批量移动到目标媒体源或子目录下并更新索引。高危操作。",
            write: true,
            schema: object(
                json!({
                    "fileIds": string_array("源文件 ID 列表。"),
                    "targetSourceId": string("目标媒体源 ID。"),
                    "targetPath": string("可选：目标媒体源下的相对目录路径。"),
                }),
                &["fileIds", "targetSourceId"],
            ),
        },
        ToolSpec {
            name: "file_reanalyze",
            title: "重新分析文件",
            description: "对指定文件重新执行媒体信息探测、缩略图与特征分析。",
            write: true,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "file_reverify",
            title: "重新校验文件",
            description: "重新计算文件哈希并校验磁盘文件是否存在且完好。",
            write: true,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "file_reveal",
            title: "在资源管理器中定位文件",
            description: "调用系统资源管理器打开并选中指定文件。高危/外部动作。",
            write: true,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "rating_set",
            title: "设置文件评分",
            description: "为单个文件设置评分（整数 0–5；0 表示清除评分）。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("文件 ID。"),
                    "rating": integer("评分（0–5）。"),
                }),
                &["fileId", "rating"],
            ),
        },
        ToolSpec {
            name: "color_set",
            title: "设置文件色板",
            description: "手动写入文件的主色板 JSON 字符串。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("文件 ID。"),
                    "colorJson": string("色板 JSON 字符串。"),
                }),
                &["fileId", "colorJson"],
            ),
        },
        ToolSpec {
            name: "color_extract",
            title: "提取文件主色板",
            description: "异步提取指定图片/视频/音频封面的主色板并落库。",
            write: true,
            schema: object(json!({ "fileId": string("文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "color_ensure_batch",
            title: "批量补齐主色板",
            description: "批量确保一组文件的主色板存在（缺失的自动提取），返回 fileId → 色值数组映射。",
            write: true,
            schema: object(
                json!({ "fileIds": string_array("文件 ID 列表。") }),
                &["fileIds"],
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
        "file_query" => {
            let filter = match query_filter(args) {
                Ok(filter) => filter,
                Err(message) => return Some(Ok(Err(message))),
            };
            Ok(flatten(crate::commands::file::file_query(
                repo_id,
                filter,
                opt_str(args, "cursor"),
                Some(opt_i64(args, "limit").unwrap_or(200).clamp(1, 1000)),
                state,
            ))
            .and_then(to_json))
        }
        "file_metadata" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(crate::commands::file::file_metadata(
                repo_id, file_id, state,
            ))
            .and_then(to_json))
        })(),
        "file_path" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                flatten(crate::commands::file::file_path(repo_id, file_id, state))
                    .map(|path| json!({ "path": path })),
            )
        })(),
        "rating_get" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                flatten(crate::commands::rating::rating_get(repo_id, file_id, state))
                    .and_then(to_json),
            )
        })(),
        "rating_batch" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            Ok(flatten(crate::commands::rating::rating_batch(
                repo_id, file_ids, state,
            ))
            .and_then(to_json))
        })(),
        "color_get" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                flatten(crate::commands::color::color_get(repo_id, file_id, state))
                    .and_then(to_json),
            )
        })(),
        "file_rename" => (|| {
            let file_id = req_str(args, "fileId")?;
            let new_name = req_str(args, "newName")?;
            Ok(flatten(crate::commands::file::file_rename(
                repo_id, file_id, new_name, state,
            ))
            .and_then(to_json))
        })(),
        "file_trash" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            Ok(
                flatten(crate::commands::file::file_trash(repo_id, file_ids, state))
                    .map(|count| json!({ "trashed": count })),
            )
        })(),
        "file_set_marks" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            let add = opt_str_list(args, "add")?;
            let remove = opt_str_list(args, "remove")?;
            Ok(flatten(crate::commands::file::file_set_marks(
                repo_id, file_ids, add, remove, state,
            ))
            .map(|count| json!({ "affected": count })))
        })(),
        "file_mark_folder" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let relative_path = req_str(args, "relativePath")?;
            let mark = req_str(args, "mark")?;
            let enabled = req_bool(args, "enabled")?;
            Ok(flatten(crate::commands::file::file_mark_folder(
                repo_id,
                source_id,
                relative_path,
                mark,
                enabled,
                state,
            ))
            .map(|file_id| json!({ "file_id": file_id })))
        })(),
        "file_purge_mark" => (|| {
            let mark = req_str(args, "mark")?;
            Ok(
                flatten(crate::commands::file::file_purge_mark(repo_id, mark, state))
                    .map(|count| json!({ "purged": count })),
            )
        })(),
        "file_copy" | "file_move" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            let target_source_id = req_str(args, "targetSourceId")?;
            let target_path = opt_str(args, "targetPath");
            let resp = if name == "file_copy" {
                crate::commands::fsops::fsops_copy(
                    repo_id,
                    file_ids,
                    target_source_id,
                    target_path,
                    state,
                )
            } else {
                crate::commands::fsops::fsops_move(
                    repo_id,
                    file_ids,
                    target_source_id,
                    target_path,
                    state,
                )
            };
            Ok(flatten(resp).and_then(to_json))
        })(),
        "file_reanalyze" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::file::task::file_reanalyze(
                repo_id,
                file_id,
                state,
                app.clone(),
            )))
        })(),
        "file_reverify" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(crate::commands::file::file_reverify(
                repo_id, file_id, state,
            ))
            .map(|status| json!({ "status": status })))
        })(),
        "file_reveal" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                block_on_async_unit(crate::commands::file::file_reveal(repo_id, file_id, state))
                    .map(|()| json!({ "ok": true })),
            )
        })(),
        "rating_set" => (|| {
            let file_id = req_str(args, "fileId")?;
            let rating = req_i64(args, "rating")?;
            Ok(flatten_unit(crate::commands::rating::rating_set(
                repo_id, file_id, rating, state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        "color_set" => (|| {
            let file_id = req_str(args, "fileId")?;
            let color_json = req_str(args, "colorJson")?;
            Ok(flatten_unit(crate::commands::color::color_set(
                repo_id, file_id, color_json, state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        "color_extract" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::color::color_extract(
                repo_id,
                file_id,
                state,
                app.clone(),
            )))
        })(),
        "color_ensure_batch" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            Ok(block_on_async(crate::commands::color::color_ensure_batch(
                repo_id, file_ids, state,
            )))
        })(),
        _ => return None,
    };
    Some(res)
}
