//! 仓库、媒体源、任务、设置、界面页、面板标记与应用信息 MCP 工具集。

use serde_json::{Value, json};
use tauri::Manager;

use super::blueprint_tools::req_json_str;
use super::jsonrpc::{INVALID_PARAMS, RpcError};
use super::tools::{
    ToolSpec, block_on_async, boolean, current_repo, flatten, flatten_unit, object, opt_bool,
    opt_str, opt_str_keep_empty, req_str, req_str_list, string, string_array, to_json,
};
use crate::AppState;
use crate::commands::shared::emit_hp_checked;

fn json_doc_or_empty_schema(desc: &str) -> Value {
    json!({
        "type": ["string", "object"],
        "description": desc,
    })
}

/// 只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "repo_list",
            title: "列出仓库",
            description: "列出本机已注册的全部仓库（含各自的库路径与最后打开时间）。无参数。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "repo_current",
            title: "当前仓库",
            description: "返回当前在仓鼠颊里打开的仓库；未打开时 repo_id 为 null。MCP 的其它工具默认作用在当前仓库上。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "repo_get_default",
            title: "读取默认仓库",
            description: "读取应用启动时默认打开的仓库 ID（未设置返回 null）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "source_list",
            title: "列出媒体源",
            description: "列出当前仓库挂载的所有媒体源（含 ID、本地路径、别名与健康状态）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "source_tree",
            title: "媒体源目录树",
            description: "返回当前仓库所有媒体源及已索引子目录的树形结构。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "source_health",
            title: "检查媒体源健康状态",
            description: "检测当前仓库所有媒体源本地路径是否可达、是否存在离线源。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "source_exclusions",
            title: "列出扫描排除目录",
            description: "列出当前仓库（或指定媒体源）的扫描排除相对路径列表。",
            write: false,
            schema: object(
                json!({
                    "sourceId": string("可选：仅查询指定媒体源 ID。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "source_unmount_preview",
            title: "预览卸载媒体源影响",
            description: "在实际卸载前预览受影响的文件数、相册数与引用关系，不修改任何数据。",
            write: false,
            schema: object(json!({ "sourceId": string("媒体源 ID。") }), &["sourceId"]),
        },
        ToolSpec {
            name: "source_program_roots",
            title: "列出已登记程序根",
            description: "返回当前仓库跨源聚合的全部已登记程序根目录（sourceId/relativePath/fileId）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "task_status",
            title: "查询后台任务状态",
            description: "查询当前扫描、卸载等长任务的运行状态、进度与任务 ID。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "setting_list",
            title: "列出全部设置项",
            description: "列出应用与全部内置面板的设置声明及当前生效值。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "setting_get",
            title: "读取单个设置项",
            description: "读取指定键的设置值（缺省按当前仓库作用域解析，全局键自动回落全局）。",
            write: false,
            schema: object(
                json!({ "key": string("设置键名，例如 ui.theme 或 mcp.port。") }),
                &["key"],
            ),
        },
        ToolSpec {
            name: "interface_pages_get",
            title: "读取界面页分组",
            description: "读取当前仓库垂直界面页标签条的分组 JSON 字符串（未设置返回 null）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "panel_marks_get",
            title: "读取面板本地标记",
            description: "读取当前仓库源/相册面板的本地标记状态 JSON 字符串（未设置返回 null）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "app_info",
            title: "读取应用构建信息",
            description: "返回仓鼠颊当前版本、构建管线（dev/release）、构建时间、提交哈希与仓库地址。",
            write: false,
            schema: object(json!({}), &[]),
        },
    ]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "repo_create",
            title: "新建仓库",
            description: "创建一个新的仓鼠颊仓库（可选指定自定义 SQLite 文件路径）。",
            write: true,
            schema: object(
                json!({
                    "name": string("仓库名称（不能为空）。"),
                    "dbPath": string("可选：自定义数据库绝对路径。"),
                }),
                &["name"],
            ),
        },
        ToolSpec {
            name: "repo_open",
            title: "打开/切换仓库",
            description: "切换当前打开的仓库并广播 repo.changed 通知桌面端同步。高危操作：影响全局上下文。",
            write: true,
            schema: object(json!({ "repoId": string("目标仓库 ID。") }), &["repoId"]),
        },
        ToolSpec {
            name: "repo_close",
            title: "关闭当前仓库",
            description: "停止文件监听与调度线程并关闭当前仓库，同时广播 repo.changed。高危操作。",
            write: true,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "repo_rename",
            title: "重命名仓库",
            description: "修改指定仓库（缺省当前仓库）的显示名称。",
            write: true,
            schema: object(
                json!({
                    "name": string("新的仓库名称。"),
                    "repoId": string("可选：目标仓库 ID，缺省使用当前打开仓库。"),
                }),
                &["name"],
            ),
        },
        ToolSpec {
            name: "repo_backup",
            title: "备份仓库数据库",
            description: "将指定仓库（缺省当前仓库）的数据库备份到目标绝对路径。",
            write: true,
            schema: object(
                json!({
                    "destPath": string("备份目标文件的绝对路径。"),
                    "repoId": string("可选：目标仓库 ID，缺省使用当前打开仓库。"),
                }),
                &["destPath"],
            ),
        },
        ToolSpec {
            name: "repo_set_default",
            title: "设置默认仓库",
            description: "设置应用启动时默认打开的仓库 ID。",
            write: true,
            schema: object(
                json!({
                    "repoId": string("可选：目标仓库 ID，缺省使用当前打开仓库。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "source_mount",
            title: "挂载媒体源",
            description: "向当前仓库挂载一个本地目录作为媒体源（可选指定别名与父源）。高危操作。",
            write: true,
            schema: object(
                json!({
                    "localPath": string("本地目录绝对路径。"),
                    "alias": string("可选：媒体源显示别名。"),
                    "parentSourceId": string("可选：父媒体源 ID。"),
                }),
                &["localPath"],
            ),
        },
        ToolSpec {
            name: "source_unmount",
            title: "卸载媒体源",
            description: "从当前仓库异步卸载指定媒体源及其索引记录（不删除磁盘文件）。高危操作。",
            write: true,
            schema: object(json!({ "sourceId": string("媒体源 ID。") }), &["sourceId"]),
        },
        ToolSpec {
            name: "source_rename",
            title: "重命名媒体源",
            description: "修改媒体源的显示别名。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "alias": string("新的别名。"),
                }),
                &["sourceId", "alias"],
            ),
        },
        ToolSpec {
            name: "source_scan",
            title: "扫描媒体源",
            description: "对指定媒体源发起增量扫描或全量重扫（full=true）。异步执行完成后返回结果。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "full": boolean("可选：true 表示全量扫描，默认 false 增量扫描。"),
                }),
                &["sourceId"],
            ),
        },
        ToolSpec {
            name: "source_relocate",
            title: "重定位媒体源路径",
            description: "将已挂载的媒体源指向新的本地目录路径。高危操作。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "localPath": string("新的本地目录绝对路径。"),
                }),
                &["sourceId", "localPath"],
            ),
        },
        ToolSpec {
            name: "source_exclude",
            title: "添加扫描排除目录",
            description: "将指定媒体源内的相对路径加入扫描排除清单。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "relativePath": string("相对于媒体源根目录的路径。"),
                }),
                &["sourceId", "relativePath"],
            ),
        },
        ToolSpec {
            name: "source_unexclude",
            title: "移除扫描排除目录",
            description: "从指定媒体源的扫描排除清单中批量移除相对路径。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "relativePaths": string_array("要移除的相对路径列表。"),
                }),
                &["sourceId", "relativePaths"],
            ),
        },
        ToolSpec {
            name: "task_cancel",
            title: "取消后台任务",
            description: "按 taskId 请求取消正在运行的后台任务。",
            write: true,
            schema: object(json!({ "taskId": string("任务 ID。") }), &["taskId"]),
        },
        ToolSpec {
            name: "task_pause",
            title: "暂停后台任务",
            description: "按 taskId 暂停支持暂停的长任务（如扫描）。",
            write: true,
            schema: object(json!({ "taskId": string("任务 ID。") }), &["taskId"]),
        },
        ToolSpec {
            name: "task_resume",
            title: "恢复后台任务",
            description: "按 taskId 恢复已暂停的长任务。",
            write: true,
            schema: object(json!({ "taskId": string("任务 ID。") }), &["taskId"]),
        },
        ToolSpec {
            name: "setting_set",
            title: "写入设置项",
            description: "按设置注册表校验并写入单个应用/面板设置值（如 panel.player.qualityPreset），并广播 setting.changed 热更新界面。",
            write: true,
            schema: object(
                json!({
                    "key": string("设置键（如 panel.player.qualityPreset）。"),
                    "value": {
                        "type": ["string", "number", "boolean"],
                        "description": "设置值（标量）。",
                    },
                }),
                &["key", "value"],
            ),
        },
        ToolSpec {
            name: "setting_reset",
            title: "重置设置项",
            description: "删除单个已写入的设置值，使其恢复声明默认值并广播 setting.changed。",
            write: true,
            schema: object(json!({ "key": string("设置键。") }), &["key"]),
        },
        ToolSpec {
            name: "interface_pages_set",
            title: "保存界面页分组",
            description: "覆盖写入当前仓库垂直界面页标签条的分组 JSON（传字符串或 JSON 对象；空串表示清空）。",
            write: true,
            schema: object(
                json!({
                    "pagesJson": json_doc_or_empty_schema("界面页分组 JSON 字符串或对象。"),
                }),
                &["pagesJson"],
            ),
        },
        ToolSpec {
            name: "panel_marks_set",
            title: "保存面板本地标记",
            description: "覆盖写入当前仓库源/相册面板的本地标记 JSON（传字符串或 JSON 对象；空串表示清空）。",
            write: true,
            schema: object(
                json!({
                    "marksJson": json_doc_or_empty_schema("面板标记 JSON 字符串或对象。"),
                }),
                &["marksJson"],
            ),
        },
    ]
}

fn target_repo_id(args: &Value, current_repo_id: &str) -> Result<String, RpcError> {
    if let Some(id) = opt_str(args, "repoId") {
        Ok(id)
    } else if !current_repo_id.is_empty() {
        Ok(current_repo_id.to_string())
    } else {
        Err(RpcError::new(
            INVALID_PARAMS,
            "缺少参数 repoId，且当前未打开仓库",
        ))
    }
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
        "repo_list" => Ok(flatten(crate::commands::repo::repo_list(state)).and_then(to_json)),
        "repo_current" => Ok(Ok(json!({ "repo_id": current_repo(&state) }))),
        "repo_get_default" => {
            Ok(flatten(crate::commands::repo::repo_get_default(state)).and_then(to_json))
        }
        "source_list" => {
            Ok(flatten(crate::commands::source::source_list(repo_id, state)).and_then(to_json))
        }
        "source_tree" => {
            Ok(flatten(crate::commands::source::source_tree(repo_id, state)).and_then(to_json))
        }
        "source_health" => {
            Ok(flatten(crate::commands::source::source_health(repo_id, state)).and_then(to_json))
        }
        "source_exclusions" => Ok(flatten(crate::commands::source::source_exclusions(
            repo_id,
            opt_str(args, "sourceId"),
            state,
        ))
        .and_then(to_json)),
        "source_unmount_preview" => (|| {
            let source_id = req_str(args, "sourceId")?;
            Ok(flatten(crate::commands::source::source_unmount_preview(
                repo_id, source_id, state,
            ))
            .and_then(to_json))
        })(),
        "source_program_roots" => Ok(flatten(
            crate::commands::program::roots::source_program_roots(repo_id, state),
        )
        .and_then(to_json)),
        "task_status" => Ok(flatten(crate::commands::source::task_status(state)).and_then(to_json)),
        "setting_list" => Ok(flatten(crate::commands::repo::setting_list(state)).and_then(to_json)),
        "setting_get" => (|| {
            let key = req_str(args, "key")?;
            let scoped_repo = if repo_id.is_empty() {
                None
            } else {
                Some(repo_id)
            };
            Ok(
                flatten(crate::commands::repo::setting_get(key, scoped_repo, state))
                    .and_then(to_json),
            )
        })(),
        "interface_pages_get" => Ok(flatten(
            crate::commands::interface_pages::interface_pages_get(repo_id, state),
        )
        .and_then(to_json)),
        "panel_marks_get" => Ok(flatten(crate::commands::panel_marks::panel_marks_get(
            repo_id, state,
        ))
        .and_then(to_json)),
        "app_info" => Ok(flatten(crate::commands::app_info::app_info(state)).and_then(to_json)),
        "repo_create" => (|| {
            let repo_name = req_str(args, "name")?;
            let db_path = opt_str(args, "dbPath");
            Ok(flatten(crate::commands::repo::repo_create(
                repo_name, db_path, state,
            ))
            .and_then(to_json))
        })(),
        "repo_open" => (|| {
            let target = req_str(args, "repoId")?;
            let out = flatten(crate::commands::repo::repo_open(
                target.clone(),
                state,
                app.clone(),
            ))
            .and_then(to_json);
            if out.is_ok() {
                emit_hp_checked(app, "repo.changed", json!({ "repoId": target }));
            }
            Ok(out)
        })(),
        "repo_close" => {
            let out = flatten_unit(crate::commands::repo::repo_close(state));
            if out.is_ok() {
                emit_hp_checked(app, "repo.changed", json!({ "repoId": "" }));
            }
            Ok(out.map(|()| json!({ "ok": true })))
        }
        "repo_rename" => (|| {
            let target = target_repo_id(args, &repo_id)?;
            let new_name = req_str(args, "name")?;
            Ok(
                flatten_unit(crate::commands::repo::repo_rename(target, new_name, state))
                    .map(|()| json!({ "ok": true })),
            )
        })(),
        "repo_backup" => (|| {
            let target = target_repo_id(args, &repo_id)?;
            let dest_path = req_str(args, "destPath")?;
            Ok(
                flatten(crate::commands::repo::repo_backup(target, dest_path, state))
                    .map(|path| json!({ "path": path })),
            )
        })(),
        "repo_set_default" => (|| {
            let target = target_repo_id(args, &repo_id)?;
            Ok(
                flatten_unit(crate::commands::repo::repo_set_default(target, state))
                    .map(|()| json!({ "ok": true })),
            )
        })(),
        "source_mount" => (|| {
            let local_path = req_str(args, "localPath")?;
            Ok(flatten(crate::commands::source::source_mount(
                repo_id,
                local_path,
                opt_str(args, "alias"),
                opt_str(args, "parentSourceId"),
                state,
                app.clone(),
            ))
            .and_then(to_json))
        })(),
        "source_unmount" => (|| {
            let source_id = req_str(args, "sourceId")?;
            Ok(block_on_async(crate::commands::source::source_unmount(
                repo_id,
                source_id,
                state,
                app.clone(),
            )))
        })(),
        "source_rename" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let alias = req_str(args, "alias")?;
            Ok(flatten_unit(crate::commands::source::source_rename(
                repo_id, source_id, alias, state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        "source_scan" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let full = opt_bool(args, "full");
            Ok(block_on_async(crate::commands::source::source_scan(
                repo_id,
                source_id,
                full,
                state,
                app.clone(),
            )))
        })(),
        "source_relocate" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let local_path = req_str(args, "localPath")?;
            Ok(flatten(crate::commands::source::source_relocate(
                repo_id, source_id, local_path, state,
            ))
            .and_then(to_json))
        })(),
        "source_exclude" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let rel = req_str(args, "relativePath")?;
            Ok(flatten(crate::commands::source::source_exclude(
                repo_id, source_id, rel, state,
            ))
            .and_then(to_json))
        })(),
        "source_unexclude" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let rels = req_str_list(args, "relativePaths")?;
            Ok(flatten(crate::commands::source::source_unexclude(
                repo_id, source_id, rels, state,
            ))
            .and_then(to_json))
        })(),
        "task_cancel" => (|| {
            let task_id = req_str(args, "taskId")?;
            Ok(flatten(crate::commands::source::task_cancel(task_id, state)).and_then(to_json))
        })(),
        "task_pause" => (|| {
            let task_id = req_str(args, "taskId")?;
            Ok(flatten(crate::commands::source::task_pause(task_id, state)).and_then(to_json))
        })(),
        "task_resume" => (|| {
            let task_id = req_str(args, "taskId")?;
            Ok(flatten(crate::commands::source::task_resume(task_id, state)).and_then(to_json))
        })(),
        "setting_set" => (|| {
            let key = req_str(args, "key")?;
            let Some(value) = args.get("value").cloned() else {
                return Err(RpcError::new(INVALID_PARAMS, "缺少参数 value"));
            };
            let scoped_repo = if repo_id.is_empty() {
                None
            } else {
                Some(repo_id)
            };
            Ok(flatten(crate::commands::repo::setting_set(
                key,
                value,
                scoped_repo,
                state,
                app.clone(),
            ))
            .and_then(to_json))
        })(),
        "setting_reset" => (|| {
            let key = req_str(args, "key")?;
            let scoped_repo = if repo_id.is_empty() {
                None
            } else {
                Some(repo_id)
            };
            Ok(flatten(crate::commands::repo::setting_reset(
                key,
                scoped_repo,
                state,
                app.clone(),
            ))
            .and_then(to_json))
        })(),
        "interface_pages_set" => (|| {
            let pages_json = match opt_str_keep_empty(args, "pagesJson") {
                Some(s) => s,
                None => req_json_str(args, "pagesJson")?,
            };
            Ok(
                flatten_unit(crate::commands::interface_pages::interface_pages_set(
                    repo_id, pages_json, state,
                ))
                .map(|()| json!({ "ok": true })),
            )
        })(),
        "panel_marks_set" => (|| {
            let marks_json = match opt_str_keep_empty(args, "marksJson") {
                Some(s) => s,
                None => req_json_str(args, "marksJson")?,
            };
            Ok(flatten_unit(crate::commands::panel_marks::panel_marks_set(
                repo_id, marks_json, state,
            ))
            .map(|()| json!({ "ok": true })))
        })(),
        _ => return None,
    };
    Some(res)
}
