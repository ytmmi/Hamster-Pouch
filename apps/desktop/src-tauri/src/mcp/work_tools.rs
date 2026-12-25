//! 漫画与作品档案 MCP 工具集（复用既有命令实现）。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::RpcError;
use super::tools::{
    ToolSpec, flatten, flatten_unit, integer, number, object, opt_i64, opt_str, opt_str_keep_empty,
    opt_usize, req_f64, req_i64, req_str, req_str_list, string, string_array, to_json,
};
use crate::AppState;

/// 只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "manga_list",
            title: "列出漫画",
            description: "列出当前仓库中带 manga 标记的对象（包含图像文件夹、无加密含图压缩包及手动标记的文件夹/压缩包/PDF，含父目录折叠）。",
            write: false,
            schema: object(
                json!({
                    "sourceId": string("可选：限定媒体源 ID。"),
                    "dirPrefix": string("可选：限定目录前缀。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "manga_meta",
            title: "漫画元信息",
            description: "获取单部漫画的源类型（archive/folder/pdf）、是否加密、总页数、首页键及章节列表。",
            write: false,
            schema: object(
                json!({ "fileId": string("漫画文件或目录行 ID。") }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "manga_pages",
            title: "漫画页列表",
            description: "获取漫画（或指定章节）自然排序后的页面键列表。",
            write: false,
            schema: object(
                json!({
                    "fileId": string("漫画文件或目录行 ID。"),
                    "chapterKey": string("可选：章节键（来自 manga_meta.chapters[].key）。"),
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "manga_cover",
            title: "读取漫画封面",
            description: "获取单部漫画的封面图路径与缓存元数据。",
            write: false,
            schema: object(
                json!({ "fileId": string("漫画文件或目录行 ID。") }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "work_profile_get",
            title: "获取作品档案",
            description: "获取漫画/图书作品档案（显示名、简介、标记与阅读统计摘要）。",
            write: false,
            schema: object(
                json!({ "fileId": string("作品文件或目录行 ID。") }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "work_reading_sessions",
            title: "查询阅读记录",
            description: "列出作品最近的阅读会话记录（章节、页码、进度、时长）。",
            write: false,
            schema: object(
                json!({
                    "fileId": string("作品文件或目录行 ID。"),
                    "limit": integer("最多返回条数，默认 20。"),
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "work_reading_stats_batch",
            title: "批量获取阅读统计",
            description: "批量查询一组漫画/图书作品的阅读统计摘要。",
            write: false,
            schema: object(
                json!({ "fileIds": string_array("作品文件或目录行 ID 列表。") }),
                &["fileIds"],
            ),
        },
        ToolSpec {
            name: "work_related",
            title: "推荐相关作品",
            description: "基于共享标签推荐同作者/同系列相关漫画或图书作品。",
            write: false,
            schema: object(
                json!({
                    "fileId": string("作品文件或目录行 ID。"),
                    "kind": string("作品类型（manga / book）。"),
                    "limit": integer("可选：最多返回条数。"),
                }),
                &["fileId", "kind"],
            ),
        },
    ]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "manga_set_cover",
            title: "设置漫画封面",
            description: "为漫画设置本地图片作为自定义封面。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("漫画文件或目录行 ID。"),
                    "imagePath": string("本地封面图片绝对路径。"),
                }),
                &["fileId", "imagePath"],
            ),
        },
        ToolSpec {
            name: "manga_clear_cover",
            title: "清除漫画封面",
            description: "清除漫画自定义封面并删除落盘图片文件。",
            write: true,
            schema: object(
                json!({ "fileId": string("漫画文件或目录行 ID。") }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "manga_set_cover_from_page",
            title: "从漫画页设封面",
            description: "将漫画指定页导出并设为自定义封面。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("漫画文件或目录行 ID。"),
                    "pageKey": string("页面键（来自 manga_pages）。"),
                    "chapterKey": string("可选：章节键。"),
                }),
                &["fileId", "pageKey"],
            ),
        },
        ToolSpec {
            name: "work_profile_update",
            title: "更新作品档案",
            description: "更新作品的显示标题和/或简介（传空字符串可清空）。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("作品文件或目录行 ID。"),
                    "displayTitle": string("可选：自定义显示标题；传空字符串清空。"),
                    "description": string("可选：简介文本；传空字符串清空。"),
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "work_reading_record",
            title: "记录阅读进度",
            description: "写入一条漫画或图书的阅读会话与进度快照。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("作品文件或目录行 ID。"),
                    "kind": { "type": "string", "enum": ["manga", "book"], "description": "阅读类型。" },
                    "chapterKey": string("可选：章节键。"),
                    "pageIndex": integer("当前页码（0-indexed）。"),
                    "pageCount": integer("总页数（可选）。"),
                    "progress": number("阅读进度 0.0~1.0。"),
                    "durationSec": integer("本次阅读时长（秒）。"),
                }),
                &["fileId", "kind", "pageIndex", "progress", "durationSec"],
            ),
        },
        ToolSpec {
            name: "work_reveal",
            title: "在资源管理器中定位作品",
            description: "调用系统资源管理器打开并定位作品文件或目录。高危/外部动作。",
            write: true,
            schema: object(
                json!({ "fileId": string("作品文件或目录行 ID。") }),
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
        "manga_list" => Ok(flatten(crate::commands::manga::manga_list(
            repo_id,
            opt_str(args, "sourceId"),
            opt_str(args, "dirPrefix"),
            state,
        ))
        .and_then(to_json)),
        "manga_meta" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                flatten(crate::commands::manga::manga_meta(repo_id, file_id, state))
                    .and_then(to_json),
            )
        })(),
        "manga_pages" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(crate::commands::manga::pages::manga_pages(
                repo_id,
                file_id,
                opt_str(args, "chapterKey"),
                state,
            ))
            .and_then(to_json))
        })(),
        "manga_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(crate::commands::manga::cover::manga_cover(
                repo_id,
                file_id,
                state,
                app.clone(),
            ))
            .and_then(to_json))
        })(),
        "manga_set_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            let image_path = req_str(args, "imagePath")?;
            Ok(flatten(crate::commands::manga::cover::manga_set_cover(
                repo_id, file_id, image_path, state,
            ))
            .and_then(to_json))
        })(),
        "manga_clear_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                flatten_unit(crate::commands::manga::cover::manga_clear_cover(
                    repo_id, file_id, state,
                ))
                .map(|()| json!({ "ok": true })),
            )
        })(),
        "manga_set_cover_from_page" => (|| {
            let file_id = req_str(args, "fileId")?;
            let page_key = req_str(args, "pageKey")?;
            Ok(
                flatten(crate::commands::manga::cover::manga_set_cover_from_page(
                    repo_id,
                    file_id,
                    opt_str(args, "chapterKey"),
                    page_key,
                    state,
                    app.clone(),
                ))
                .and_then(to_json),
            )
        })(),
        "work_profile_get" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                flatten(crate::commands::work::work_profile(repo_id, file_id, state))
                    .and_then(to_json),
            )
        })(),
        "work_profile_update" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(crate::commands::work::work_update_profile(
                repo_id,
                file_id,
                opt_str_keep_empty(args, "displayTitle"),
                opt_str_keep_empty(args, "description"),
                state,
            ))
            .and_then(to_json))
        })(),
        "work_reading_record" => (|| {
            let file_id = req_str(args, "fileId")?;
            let kind = req_str(args, "kind")?;
            let page_index = req_i64(args, "pageIndex")?;
            let progress = req_f64(args, "progress")?;
            let duration_sec = req_i64(args, "durationSec")?;
            Ok(flatten(crate::commands::work::work_record_reading(
                repo_id,
                file_id,
                kind,
                opt_str(args, "chapterKey"),
                page_index,
                opt_i64(args, "pageCount"),
                progress,
                duration_sec,
                state,
            ))
            .and_then(to_json))
        })(),
        "work_reading_sessions" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(crate::commands::work::work_reading_sessions(
                repo_id,
                file_id,
                opt_i64(args, "limit"),
                state,
            ))
            .and_then(to_json))
        })(),
        "work_reading_stats_batch" => (|| {
            let file_ids = req_str_list(args, "fileIds")?;
            Ok(flatten(crate::commands::work::work_reading_stats_batch(
                repo_id, file_ids, state,
            ))
            .and_then(to_json))
        })(),
        "work_related" => (|| {
            let file_id = req_str(args, "fileId")?;
            let kind = req_str(args, "kind")?;
            Ok(flatten(crate::commands::work::work_related(
                repo_id,
                file_id,
                kind,
                opt_usize(args, "limit"),
                state,
            ))
            .and_then(to_json))
        })(),
        "work_reveal" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(
                flatten_unit(crate::commands::work::work_reveal(repo_id, file_id, state))
                    .map(|()| json!({ "ok": true })),
            )
        })(),
        _ => return None,
    };
    Some(res)
}
