//! 漫画 / 作品档案 / 父子标签 MCP 工具集（复用既有命令实现）。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::RpcError;
use super::tools::{ToolSpec, flatten, object, opt_i64, opt_str, req_str, string, to_json};
use crate::AppState;

fn opt_bool(args: &Value, key: &str) -> bool {
    args.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
}

fn opt_f64(args: &Value, key: &str) -> Option<f64> {
    args.get(key).and_then(|v| v.as_f64())
}

fn req_str_vec(args: &Value, key: &str) -> Result<Vec<String>, RpcError> {
    let arr = args.get(key).and_then(|v| v.as_array()).ok_or_else(|| {
        RpcError::new(
            super::jsonrpc::INVALID_PARAMS,
            format!("缺少数组参数: {key}"),
        )
    })?;
    Ok(arr
        .iter()
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect())
}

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
                    "limit": { "type": "integer", "description": "最多返回条数，默认 20。" },
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "tag_file_with_parents",
            title: "查询对象标签及父级",
            description: "返回对象上的全部标签（人工 + 自动）及各自的层级父标签名，用于父子标签分组展示。",
            write: false,
            schema: object(
                json!({ "fileId": string("对象文件或目录行 ID。") }),
                &["fileId"],
            ),
        },
    ]
}

pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "work_profile_update",
            title: "更新作品档案",
            description: "更新作品的显示标题和/或简介（传空字符串可清空）。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("作品文件或目录行 ID。"),
                    "displayTitle": string("可选：自定义显示标题。"),
                    "description": string("可选：简介文本。"),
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
                    "pageIndex": { "type": "integer", "description": "当前页码（0-indexed）。" },
                    "pageCount": { "type": "integer", "description": "总页数（可选）。" },
                    "progress": { "type": "number", "description": "阅读进度 0.0~1.0。" },
                    "durationSec": { "type": "integer", "description": "本次阅读时长（秒）。" },
                }),
                &["fileId", "kind", "pageIndex", "progress", "durationSec"],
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
                    "enabled": { "type": "boolean", "description": "true 为添加，false 为取消。" },
                }),
                &["sourceId", "relativePath", "mark", "enabled"],
            ),
        },
        ToolSpec {
            name: "tag_add_parent_child",
            title: "添加父子标签",
            description: "为对象添加「父：子1 子2」父子标签，自动创建父/子标签并建立层级关系。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("对象文件或目录行 ID。"),
                    "parentName": string("父标签名，例如 \"作者\"。"),
                    "childNames": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "子标签名列表，支持多个。",
                    },
                }),
                &["fileId", "parentName", "childNames"],
            ),
        },
    ]
}

pub(super) fn call(
    app: &tauri::AppHandle,
    repo_id: String,
    name: &str,
    args: &Value,
) -> Option<Result<Result<Value, String>, RpcError>> {
    let state = app.state::<AppState>();
    let res = match name {
        "manga_list" => flatten(crate::commands::manga::manga_list(
            repo_id,
            opt_str(args, "sourceId"),
            opt_str(args, "dirPrefix"),
            state,
        ))
        .and_then(to_json),
        "manga_meta" => {
            let file_id = match req_str(args, "fileId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            flatten(crate::commands::manga::manga_meta(repo_id, file_id, state)).and_then(to_json)
        }
        "manga_pages" => {
            let file_id = match req_str(args, "fileId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            flatten(crate::commands::manga::pages::manga_pages(
                repo_id,
                file_id,
                opt_str(args, "chapterKey"),
                state,
            ))
            .and_then(to_json)
        }
        "work_profile_get" => {
            let file_id = match req_str(args, "fileId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            flatten(crate::commands::work::work_profile(repo_id, file_id, state)).and_then(to_json)
        }
        "work_profile_update" => {
            let file_id = match req_str(args, "fileId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            flatten(crate::commands::work::work_update_profile(
                repo_id,
                file_id,
                opt_str(args, "displayTitle"),
                opt_str(args, "description"),
                state,
            ))
            .and_then(to_json)
        }
        "work_record_reading" | "work_reading_record" => {
            let file_id = match req_str(args, "fileId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let kind = match req_str(args, "kind") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let page_index = opt_i64(args, "pageIndex").unwrap_or(0);
            let progress = opt_f64(args, "progress").unwrap_or(0.0);
            let duration_sec = opt_i64(args, "durationSec").unwrap_or(0);
            flatten(crate::commands::work::work_record_reading(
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
            .and_then(to_json)
        }
        "work_reading_sessions" => {
            let file_id = match req_str(args, "fileId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            flatten(crate::commands::work::work_reading_sessions(
                repo_id,
                file_id,
                opt_i64(args, "limit"),
                state,
            ))
            .and_then(to_json)
        }
        "file_mark_folder" => {
            let source_id = match req_str(args, "sourceId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let relative_path = match req_str(args, "relativePath") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let mark = match req_str(args, "mark") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            flatten(crate::commands::file::file_mark_folder(
                repo_id,
                source_id,
                relative_path,
                mark,
                opt_bool(args, "enabled"),
                state,
            ))
            .map(|file_id| json!({ "file_id": file_id }))
        }
        "tag_file_with_parents" => {
            let file_id = match req_str(args, "fileId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            flatten(crate::commands::tag::tag_file_with_parents(
                repo_id, file_id, state,
            ))
            .and_then(to_json)
        }
        "tag_add_parent_child" => {
            let file_id = match req_str(args, "fileId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let parent_name = match req_str(args, "parentName") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let child_names = match req_str_vec(args, "childNames") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            flatten(crate::commands::tag::tag_add_parent_child(
                repo_id,
                file_id,
                parent_name,
                child_names,
                state,
            ))
            .and_then(to_json)
        }
        _ => return None,
    };
    Some(Ok(res))
}
