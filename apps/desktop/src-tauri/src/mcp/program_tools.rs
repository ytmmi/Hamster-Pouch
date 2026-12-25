//! 程序实体与启动域 MCP 工具集。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::{INVALID_PARAMS, RpcError};
use super::tools::{
    ToolSpec, block_on_async, block_on_async_unit, boolean, flatten, integer, object, opt_bool,
    opt_i64, opt_str, opt_usize, req_str, req_str_list, string, string_array, to_json,
};
use crate::AppState;
use crate::commands::program::cover::{
    program_cover, program_exe_candidates, program_set_cover, program_set_custom_cover,
};
use crate::commands::program::import_exe::program_import_exe;
use crate::commands::program::launch::{program_launch, program_reveal};
use crate::commands::program::register::{
    ProgramRegisterArgs, ProgramUpdateArgs, program_get, program_ignore, program_ignored_list,
    program_list, program_promote_parent, program_register, program_run_stats, program_unignore,
    program_unregister, program_update,
};
use crate::commands::program::scan::program_candidates;
use crate::commands::program::scoped_scan::{ProgramScopedScanArgs, program_scoped_scan};

/// 只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "program_list",
            title: "列出已登记程序",
            description: "分页列出当前仓库中已登记的程序实体列表。",
            write: false,
            schema: object(
                json!({
                    "cursor": string("可选：分页游标。"),
                    "limit": integer("可选：页大小。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "program_get",
            title: "读取程序详情",
            description: "按 fileId 查询单个程序的完整档案（启动项、版本、封面、简介与统计）。",
            write: false,
            schema: object(json!({ "fileId": string("程序行 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "program_run_stats",
            title: "查询程序运行统计",
            description: "返回单个程序的启动次数、累计时长、最近运行记录与估算时长。",
            write: false,
            schema: object(json!({ "fileId": string("程序行 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "program_candidates",
            title: "发现未登记程序候选",
            description: "在指定媒体源或目录前缀下探测尚未登记的可执行程序目录候选。",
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
            name: "program_ignored_list",
            title: "列出已忽略程序目录",
            description: "列出被用户标记忽略、不再出现在程序候选列表中的目录。",
            write: false,
            schema: object(
                json!({
                    "sourceId": string("可选：限定媒体源 ID。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "program_cover",
            title: "读取程序封面与候选图",
            description: "返回程序当前封面路径及程序根目录内可选的封面图片文件名列表。",
            write: false,
            schema: object(json!({ "fileId": string("程序行 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "program_exe_candidates",
            title: "列出主 exe 候选",
            description: "枚举程序目录内的可执行文件候选（当前主 exe 排第一）。",
            write: false,
            schema: object(json!({ "fileId": string("程序行 ID。") }), &["fileId"]),
        },
    ]
}

/// 写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "program_register",
            title: "登记程序目录",
            description: "将媒体源下的目录登记为程序实体（幂等，不移动磁盘文件）。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "dirRelativePath": string("程序目录相对媒体源根的路径。"),
                    "exeRelativePath": string("可选：主 exe 相对程序根的路径。"),
                    "name": string("可选：显示名称。"),
                }),
                &["sourceId", "dirRelativePath"],
            ),
        },
        ToolSpec {
            name: "program_unregister",
            title: "取消登记程序",
            description: "移除程序索引登记（不删除磁盘文件），可选同时加入忽略清单。高危操作。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("程序行 ID。"),
                    "ignore": boolean("可选：true 表示同时忽略该目录。"),
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "program_update",
            title: "更新程序档案",
            description: "修改程序的主 exe、版本、简介、显示名、封面文件名或备用启动项；传 clear 数组可清空对应字段。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("程序行 ID。"),
                    "patch": {
                        "type": "object",
                        "description": "程序更新字段集合（camelCase，含 exeRelativePath/version/description/displayName/coverFileName/altLaunches/clear）。",
                    },
                }),
                &["fileId", "patch"],
            ),
        },
        ToolSpec {
            name: "program_ignore",
            title: "忽略程序候选目录",
            description: "将指定目录加入程序候选忽略清单。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "dirRelativePath": string("目录相对路径。"),
                }),
                &["sourceId", "dirRelativePath"],
            ),
        },
        ToolSpec {
            name: "program_unignore",
            title: "取消忽略程序目录",
            description: "将指定目录移出程序候选忽略清单。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "dirRelativePath": string("目录相对路径。"),
                }),
                &["sourceId", "dirRelativePath"],
            ),
        },
        ToolSpec {
            name: "program_promote_parent",
            title: "提升程序根到父目录",
            description: "将程序登记从当前子目录提升至其父目录并更新主 exe 相对路径。",
            write: true,
            schema: object(json!({ "fileId": string("程序行 ID。") }), &["fileId"]),
        },
        ToolSpec {
            name: "program_set_cover",
            title: "选择程序内置封面图",
            description: "从程序根目录现有图片中指定封面文件名。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("程序行 ID。"),
                    "fileName": string("程序根目录内的图片文件名。"),
                }),
                &["fileId", "fileName"],
            ),
        },
        ToolSpec {
            name: "program_set_custom_cover",
            title: "设置程序自定义封面",
            description: "使用外部本地图片为程序设置自定义封面。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("程序行 ID。"),
                    "sourcePath": string("外部封面图片绝对路径。"),
                }),
                &["fileId", "sourcePath"],
            ),
        },
        ToolSpec {
            name: "program_scoped_scan",
            title: "按需扫描程序内部",
            description: "对单个程序目录内部执行按需扫描（media / document / all）。",
            write: true,
            schema: object(
                json!({
                    "sourceId": string("媒体源 ID。"),
                    "dirRelativePath": string("程序目录相对源根的路径。"),
                    "scope": {
                        "type": "string",
                        "enum": ["media", "document", "all"],
                        "description": "扫描内容范围。",
                    },
                }),
                &["sourceId", "dirRelativePath", "scope"],
            ),
        },
        ToolSpec {
            name: "program_import_exe",
            title: "批量导入 exe 程序",
            description: "通过本地 .exe 绝对路径列表批量登记程序。",
            write: true,
            schema: object(
                json!({ "exePaths": string_array("本地 .exe 文件绝对路径列表。") }),
                &["exePaths"],
            ),
        },
        ToolSpec {
            name: "program_launch",
            title: "启动程序",
            description: "启动已登记的程序主 exe 或指定序号的备用启动项。高危/外部执行操作。",
            write: true,
            schema: object(
                json!({
                    "fileId": string("程序行 ID。"),
                    "launchIndex": integer("可选：备用启动项序号（缺省启动主 exe）。"),
                }),
                &["fileId"],
            ),
        },
        ToolSpec {
            name: "program_reveal",
            title: "在资源管理器中定位程序",
            description: "调用系统资源管理器打开并定位程序目录。高危/外部动作。",
            write: true,
            schema: object(json!({ "fileId": string("程序行 ID。") }), &["fileId"]),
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
        "program_list" => Ok(flatten(program_list(
            repo_id,
            opt_str(args, "cursor"),
            opt_i64(args, "limit"),
            state,
        ))
        .and_then(to_json)),
        "program_get" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(program_get(repo_id, file_id, state)))
        })(),
        "program_run_stats" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(program_run_stats(repo_id, file_id, state)).and_then(to_json))
        })(),
        "program_candidates" => Ok(block_on_async(program_candidates(
            repo_id,
            opt_str(args, "sourceId"),
            opt_str(args, "dirPrefix"),
            state,
            app.clone(),
        ))),
        "program_ignored_list" => Ok(flatten(program_ignored_list(
            repo_id,
            opt_str(args, "sourceId"),
            state,
        ))
        .and_then(to_json)),
        "program_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(program_cover(repo_id, file_id, state)))
        })(),
        "program_exe_candidates" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(program_exe_candidates(
                repo_id, file_id, state,
            )))
        })(),
        "program_register" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let dir_relative_path = req_str(args, "dirRelativePath")?;
            let payload = ProgramRegisterArgs {
                source_id,
                dir_relative_path,
                exe_relative_path: opt_str(args, "exeRelativePath"),
                name: opt_str(args, "name"),
            };
            Ok(flatten(program_register(repo_id, payload, state)).and_then(to_json))
        })(),
        "program_unregister" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(program_unregister(
                repo_id,
                file_id,
                opt_bool(args, "ignore"),
                state,
            ))
            .and_then(to_json))
        })(),
        "program_update" => (|| {
            let file_id = req_str(args, "fileId")?;
            let patch_val = args
                .get("patch")
                .cloned()
                .ok_or_else(|| RpcError::new(INVALID_PARAMS, "缺少参数 patch（对象）"))?;
            let patch: ProgramUpdateArgs = serde_json::from_value(patch_val)
                .map_err(|e| RpcError::new(INVALID_PARAMS, format!("patch 参数不合法: {e}")))?;
            Ok(flatten(program_update(repo_id, file_id, patch, state)).and_then(to_json))
        })(),
        "program_ignore" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let dir_relative_path = req_str(args, "dirRelativePath")?;
            Ok(
                flatten(program_ignore(repo_id, source_id, dir_relative_path, state))
                    .and_then(to_json),
            )
        })(),
        "program_unignore" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let dir_relative_path = req_str(args, "dirRelativePath")?;
            Ok(flatten(program_unignore(
                repo_id,
                source_id,
                dir_relative_path,
                state,
            ))
            .and_then(to_json))
        })(),
        "program_promote_parent" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(flatten(program_promote_parent(repo_id, file_id, state)).and_then(to_json))
        })(),
        "program_set_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            let file_name = req_str(args, "fileName")?;
            Ok(flatten(program_set_cover(repo_id, file_id, file_name, state)).and_then(to_json))
        })(),
        "program_set_custom_cover" => (|| {
            let file_id = req_str(args, "fileId")?;
            let source_path = req_str(args, "sourcePath")?;
            Ok(block_on_async(program_set_custom_cover(
                repo_id,
                file_id,
                source_path,
                state,
            )))
        })(),
        "program_scoped_scan" => (|| {
            let source_id = req_str(args, "sourceId")?;
            let dir_relative_path = req_str(args, "dirRelativePath")?;
            let scope = req_str(args, "scope")?;
            let payload = ProgramScopedScanArgs {
                dir_relative_path,
                scope,
            };
            Ok(block_on_async(program_scoped_scan(
                repo_id,
                source_id,
                payload,
                state,
                app.clone(),
            )))
        })(),
        "program_import_exe" => (|| {
            let exe_paths = req_str_list(args, "exePaths")?;
            Ok(block_on_async(program_import_exe(
                repo_id, exe_paths, state,
            )))
        })(),
        "program_launch" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async(program_launch(
                repo_id,
                file_id,
                opt_usize(args, "launchIndex"),
                state,
                app.clone(),
            )))
        })(),
        "program_reveal" => (|| {
            let file_id = req_str(args, "fileId")?;
            Ok(block_on_async_unit(program_reveal(repo_id, file_id, state))
                .map(|()| json!({ "ok": true })))
        })(),
        _ => return None,
    };
    Some(res)
}
