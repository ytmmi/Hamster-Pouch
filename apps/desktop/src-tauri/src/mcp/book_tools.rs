//! 图书与阅读批注 MCP 工具集。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::RpcError;
use super::tools::{
    ToolSpec, block_on_async, block_on_async_unit, integer, object, opt_str, opt_u32, req_str,
    req_str_list, string, string_array,
};
use crate::AppState;

/// 只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "book_meta",
            title: "图书元信息",
            description: "读取图书/PDF 文件的标题、作者、格式、页数或章节摘要。",
            write: false,
            schema: object(json!({ "fileId": string("图书文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "book_toc",
            title: "图书目录",
            description: "提取图书或 PDF 的目录树（含标题与跳转游标/页码）。",
            write: false,
            schema: object(json!({ "fileId": string("图书文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "book_content",
            title: "读取图书正文",
            description: "按游标读取图书正文分片，返回本片文本与 next_cursor。",
            write: false,
            schema: object(
                json!({
                    "fileId": string("图书文件 ID。"),
                    "cursor": string("可选：上一片返回的游标。"),
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "book_search",
            title: "检索图书正文",
            description: "在指定图书全文中搜索关键字，返回命中片段与跳转位置。",
            write: false,
            schema: object(
                json!({
                    "fileId": string("图书文件 ID。"),
                    "query": string("搜索关键词。"),
                    "limit": integer("可选：最大命中数。"),
                }),
                &["fileId", "query"],
            ),
        },
        ToolSpec {
            name: "book_cover",
            title: "读取图书封面",
            description: "读取单本图书的封面信息（含自定义封面覆盖与提取结果）。",
            write: false,
            schema: object(json!({ "fileId": string("图书文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "book_covers",
            title: "批量读取图书封面",
            description: "批量查询一组图书的封面信息。",
            write: false,
            schema: object(
                json!({ "fileIds": string_array("图书文件 ID 列表。") }),
                &["fileIds"],
            ),
        },
        ToolSpec {
            name: "reader_annotations",
            title: "读取阅读批注",
            description: "列出指定图书的书签、高亮与笔记批注。",
            write: false,
            schema: object(json!({ "fileId": string("图书文件 ID。") }), &["fileId"]),
        },
    ]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "book_set_cover",
            title: "设置图书封面",
            description: "为图书设置自定义封面（图片路径或纯色等）。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("图书文件 ID。"),
                    "kind": string("封面类型（如 file / color）。"),
                    "value": string("封面值（本地图片绝对路径或色值）。"),
                }),
                &["fileId", "kind", "value"],
            ),
        },
        ToolSpec {
            name: "book_clear_cover",
            title: "清除图书自定义封面",
            description: "清除图书的自定义封面覆盖，恢复默认提取封面。",
            write: true,
            schema: object(json!({ "fileId": string("图书文件 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "reader_add_annotation",
            title: "新增阅读批注",
            description: "为图书新增书签、高亮或笔记批注。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("图书文件 ID。"),
                    "kind": string("批注类型（bookmark / highlight / note）。"),
                    "cursor": string("正文定位游标或页码。"),
                    "progress": integer("可选：阅读进度百分比（0–100）。"),
                    "title": string("可选：标题。"),
                    "excerpt": string("可选：摘录原文。"),
                    "note": string("可选：批注笔记。"),
                }),
                &["fileId", "kind", "cursor"],
            ),
        },
        ToolSpec {
            name: "reader_delete_annotation",
            title: "删除阅读批注",
            description: "按 annotationId 删除一条阅读批注。",
            write: true,
            schema: object(
                json!({ "annotationId": string("批注 ID。") }),
                &["annotationId"],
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
        "book_meta" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::book::book_meta(
                repo_id, file_id, state,
            )))
        })(),
        "book_toc" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::book::book_toc(
                repo_id, file_id, state,
            )))
        })(),
        "book_content" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::book::book_content(
                repo_id,
                file_id,
                opt_str(args, "cursor"),
                state,
            )))
        })(),
        "book_search" => (|| {
            let file_id = req_str(args, "fileId")?;
            let query = req_str(args, "query")?;
            Ok(block_on_async(crate::commands::book::book_search(
                repo_id,
                file_id,
                query,
                opt_u32(args, "limit"),
                state,
            )))
        })(),
        "book_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::book::book_cover(
                repo_id, file_id, state,
            )))
        })(),
        "book_covers" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            Ok(block_on_async(crate::commands::book::book_covers(
                repo_id, file_ids, state,
            )))
        })(),
        "reader_annotations" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::reader::reader_annotations(
                repo_id, file_id, state,
            )))
        })(),
        "book_set_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            let kind = req_str(args, "kind")?;
            let value = req_str(args, "value")?;
            Ok(block_on_async(crate::commands::book::book_set_cover(
                repo_id, file_id, kind, value, state,
            )))
        })(),
        "book_clear_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(crate::commands::book::book_clear_cover(
                repo_id, file_id, state,
            )))
        })(),
        "reader_add_annotation" => (|| {
            let file_id = req_str(args, "fileId")?;
            let kind = req_str(args, "kind")?;
            let cursor = req_str(args, "cursor")?;
            let progress = opt_u32(args, "progress").unwrap_or(0);
            let title = opt_str(args, "title").unwrap_or_default();
            let excerpt = opt_str(args, "excerpt").unwrap_or_default();
            let note = opt_str(args, "note").unwrap_or_default();
            Ok(block_on_async(
                crate::commands::reader::reader_add_annotation(
                    repo_id, file_id, kind, cursor, progress, title, excerpt, note, state,
                ),
            ))
        })(),
        "reader_delete_annotation" => (|| {
            let annotation_id = req_str(args, "annotationId")?;
            Ok(
                block_on_async_unit(crate::commands::reader::reader_delete_annotation(
                    repo_id,
                    annotation_id,
                    state,
                ))
                .map(|()| json!({ "ok": true })),
            )
        })(),
        _ => return None,
    };
    Some(res)
}
