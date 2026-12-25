//! MCP 布局预设与绑定工具：定义与执行桥接。
//!
//! 职责边界：不重写业务逻辑，直接调用 `crate::commands::layout::*` 与 `hp_global::GlobalDb`；
//! 写操作统一标记 `write: true`，受 `mcp.allowWrite` 开关约束。
//! `layoutJson` 入参同时支持 JSON 字符串与 JSON 对象，减少调用方转义出错。

use serde_json::{Value, json};
use tauri::Manager;

use super::blueprint_tools::req_json_str;
use super::jsonrpc::RpcError;
use super::tools::{
    ToolSpec, flatten, object, opt_bool, opt_str, opt_str_list, req_str, req_str_list, string,
    string_array, to_json,
};
use crate::AppState;
use crate::commands::layout;
use crate::commands::shared::{emit_hp_checked, with_global_mut};

fn json_doc_schema(desc: &str) -> Value {
    json!({
        "type": ["string", "object"],
        "description": desc,
    })
}

/// 布局只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "layout_list",
            title: "列出布局预设",
            description: "列出应用级全部布局预设（含 id、名称、层 key 列表、绑定的 blueprint_ids、来源与更新时间）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "layout_get",
            title: "读取布局层 JSON",
            description: "读取指定布局预设某一层的 dockview JSON 字符串（layerKey 缺省为 \"\" 层无关快照）。",
            write: false,
            schema: object(
                json!({
                    "name": string("布局预设名称。"),
                    "layerKey": string("可选：层 key（如 \"l_main\"、\"l_2\"），缺省 \"\"。"),
                }),
                &["name"],
            ),
        },
        ToolSpec {
            name: "layout_get_default",
            title: "读取默认布局名",
            description: "读取生效的默认布局预设名。缺省按当前打开仓库解析（仓库绑定优先，其次全局默认）；传 globalOnly=true 仅读全局默认。",
            write: false,
            schema: object(
                json!({
                    "globalOnly": {
                        "type": "boolean",
                        "description": "可选：true 表示忽略仓库覆盖，只读全局默认布局。",
                    },
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "layout_blueprints",
            title: "读取布局绑定蓝图",
            description: "读取指定布局预设当前绑定的蓝图 ID 列表。",
            write: false,
            schema: object(json!({ "name": string("布局预设名称。") }), &["name"]),
        },
    ]
}

/// 布局写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "layout_save",
            title: "保存布局层",
            description: "保存指定布局预设某一层的 dockview JSON（预设不存在则新建）；可选同步覆盖 blueprintIds。开发版允许更新受保护的默认预设。",
            write: true,
            schema: object(
                json!({
                    "name": string("布局预设名称。"),
                    "layoutJson": json_doc_schema("该层 dockview 布局文档（JSON 字符串或对象）。"),
                    "layerKey": string("可选：层 key（如 \"l_main\"、\"l_2\"），缺省 \"\"。"),
                    "blueprintIds": string_array("可选：同时覆盖该预设绑定的蓝图 ID 列表。"),
                }),
                &["name", "layoutJson"],
            ),
        },
        ToolSpec {
            name: "layout_set_blueprints",
            title: "设置布局绑定蓝图",
            description: "更新指定布局预设绑定的蓝图 ID 列表。开发版允许更新受保护的默认预设。",
            write: true,
            schema: object(
                json!({
                    "name": string("布局预设名称。"),
                    "blueprintIds": string_array("要绑定的蓝图 ID 列表（可传空数组清空）。"),
                }),
                &["name", "blueprintIds"],
            ),
        },
        ToolSpec {
            name: "layout_set_default",
            title: "设为全局默认布局",
            description: "将指定布局预设设为应用级默认布局。",
            write: true,
            schema: object(json!({ "name": string("目标布局预设名称。") }), &["name"]),
        },
        ToolSpec {
            name: "layout_bind_repo",
            title: "绑定仓库布局",
            description: "为当前打开的仓库设置或清除布局预设覆盖（省略 name 表示清除覆盖、回到应用级默认）。",
            write: true,
            schema: object(
                json!({
                    "name": string("可选：要绑定的布局预设名称；缺省或空串表示清除绑定。"),
                }),
                &[],
            ),
        },
        ToolSpec {
            name: "layout_rename",
            title: "重命名布局预设",
            description: "重命名一个应用级布局预设，并广播 layout.changed。",
            write: true,
            schema: object(
                json!({
                    "name": string("原布局预设名称。"),
                    "newName": string("新布局预设名称。"),
                }),
                &["name", "newName"],
            ),
        },
        ToolSpec {
            name: "layout_delete",
            title: "删除布局预设",
            description: "删除应用级布局预设（若为默认或被仓库绑定则拒绝），并广播 layout.changed。高危操作。",
            write: true,
            schema: object(
                json!({ "name": string("要删除的布局预设名称。") }),
                &["name"],
            ),
        },
        ToolSpec {
            name: "layout_export",
            title: "导出布局预设",
            description: "将布局预设导出为 JSON 字符串；若提供 path 则同时写入目标本地文件。",
            write: true,
            schema: object(
                json!({
                    "name": string("布局预设名称。"),
                    "path": string("可选：导出目标文件绝对路径。"),
                }),
                &["name"],
            ),
        },
        ToolSpec {
            name: "layout_import",
            title: "导入布局预设",
            description: "从 JSON 字符串/对象或本地文件 path 导入布局预设，并广播 layout.changed。",
            write: true,
            schema: object(
                json!({
                    "layoutJson": json_doc_schema("布局预设导出文档（JSON 字符串或对象）。传 path 时可传空串。"),
                    "path": string("可选：从本地文件读取导入文档。"),
                }),
                &["layoutJson"],
            ),
        },
    ]
}

/// 分发执行布局工具；非布局工具返回 `None`。
pub(super) fn call(
    app: &tauri::AppHandle,
    repo_id: String,
    name: &str,
    args: &Value,
) -> Option<Result<Result<Value, String>, RpcError>> {
    let state = app.state::<AppState>();
    match name {
        "layout_list" => Some(Ok(flatten(layout::layout_list(state)).and_then(to_json))),
        "layout_get" => {
            let preset_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let layer_key = opt_str(args, "layerKey");
            Some(Ok(flatten(layout::layout_get(
                preset_name,
                layer_key,
                state,
            ))
            .and_then(to_json)))
        }
        "layout_get_default" => {
            let global_only = opt_bool(args, "globalOnly").unwrap_or(false);
            let repo_arg = if global_only || repo_id.is_empty() {
                None
            } else {
                Some(repo_id)
            };
            Some(Ok(
                flatten(layout::layout_get_default(repo_arg, state)).and_then(to_json)
            ))
        }
        "layout_blueprints" => {
            let preset_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            Some(Ok(
                flatten(layout::layout_blueprints(preset_name, state)).and_then(to_json)
            ))
        }
        "layout_save" => {
            let preset_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let layout_json = match req_json_str(args, "layoutJson") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let layer_key = opt_str(args, "layerKey");
            let blueprint_ids = match opt_str_list(args, "blueprintIds") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let out = flatten(layout::layout_save(
                preset_name,
                layout_json,
                layer_key,
                blueprint_ids,
                state,
            ))
            .and_then(to_json);
            if out.is_ok() {
                emit_hp_checked(app, "layout.changed", json!({ "source": "mcp" }));
            }
            Some(Ok(out))
        }
        "layout_set_blueprints" => {
            let preset_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let blueprint_ids = match req_str_list(args, "blueprintIds") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let allow_protected = crate::version::pipeline() == "dev";
            let res = with_global_mut(&state, |g| {
                g.set_layout_blueprints_with_options(
                    &preset_name,
                    &blueprint_ids,
                    allow_protected,
                )?;
                let preset = g.get_layout_preset(&preset_name)?.ok_or_else(|| {
                    hp_core::HpError::NotFound(format!("布局不存在: {preset_name}"))
                })?;
                Ok(json!({
                    "name": preset.name,
                    "blueprint_ids": preset.blueprint_ids,
                }))
            })
            .map_err(|e| format!("{e:?}"));
            if res.is_ok() {
                emit_hp_checked(app, "layout.changed", json!({ "source": "mcp" }));
            }
            Some(Ok(res))
        }
        "layout_set_default" => {
            let preset_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let out = flatten(layout::layout_set_default(preset_name, state))
                .map(|()| json!({ "ok": true }));
            if out.is_ok() {
                emit_hp_checked(app, "layout.changed", json!({ "source": "mcp" }));
            }
            Some(Ok(out))
        }
        "layout_bind_repo" => {
            if repo_id.is_empty() {
                return Some(Ok(Err("当前未打开仓库，无法绑定仓库布局".to_string())));
            }
            let preset_name = opt_str(args, "name");
            let out = flatten(layout::layout_bind_repo(repo_id, preset_name, state))
                .map(|()| json!({ "ok": true }));
            if out.is_ok() {
                emit_hp_checked(app, "layout.changed", json!({ "source": "mcp" }));
            }
            Some(Ok(out))
        }
        "layout_rename" => {
            let preset_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let new_name = match req_str(args, "newName") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let out = flatten(layout::layout_rename(preset_name, new_name, state))
                .map(|()| json!({ "ok": true }));
            if out.is_ok() {
                emit_hp_checked(app, "layout.changed", json!({ "source": "mcp" }));
            }
            Some(Ok(out))
        }
        "layout_delete" => {
            let preset_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let out =
                flatten(layout::layout_delete(preset_name, state)).map(|()| json!({ "ok": true }));
            if out.is_ok() {
                emit_hp_checked(app, "layout.changed", json!({ "source": "mcp" }));
            }
            Some(Ok(out))
        }
        "layout_export" => {
            let preset_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let path = opt_str(args, "path");
            Some(Ok(flatten(layout::layout_export(preset_name, path, state))
                .map(|text| json!({ "layout_json": text }))))
        }
        "layout_import" => {
            let layout_json = match req_json_str(args, "layoutJson") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let path = opt_str(args, "path");
            let out = flatten(layout::layout_import(layout_json, path, state)).and_then(to_json);
            if out.is_ok() {
                emit_hp_checked(app, "layout.changed", json!({ "source": "mcp" }));
            }
            Some(Ok(out))
        }
        _ => None,
    }
}
