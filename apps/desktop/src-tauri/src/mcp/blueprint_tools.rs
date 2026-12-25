//! MCP 蓝图工具：定义与执行桥接。
//!
//! 职责边界：不重写业务逻辑，直接调用 `crate::commands::blueprint::*`；
//! 写操作统一标记 `write: true`，受 `mcp.allowWrite` 开关约束。
//! `blueprintJson` 入参同时支持 JSON 字符串与 JSON 对象，减少调用方转义出错。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::{INVALID_PARAMS, RpcError};
use super::tools::{ToolSpec, flatten, object, opt_str, req_str, string, to_json};
use crate::AppState;
use crate::commands::blueprint;

fn json_doc_schema(desc: &str) -> Value {
    json!({
        "type": ["string", "object"],
        "description": desc,
    })
}

/// 抽取必填的蓝图 JSON 文档：支持传 JSON 字符串或直接传 JSON 对象。
pub(super) fn req_json_str(args: &Value, key: &str) -> Result<String, RpcError> {
    let Some(val) = args.get(key) else {
        return Err(RpcError::new(
            INVALID_PARAMS,
            format!("缺少参数 {key}（JSON 字符串或对象）"),
        ));
    };
    match val {
        Value::String(s) => Ok(s.clone()),
        Value::Object(_) => serde_json::to_string(val)
            .map_err(|e| RpcError::new(INVALID_PARAMS, format!("{key} 序列化失败: {e}"))),
        _ => Err(RpcError::new(
            INVALID_PARAMS,
            format!("参数 {key} 必须是 JSON 字符串或 JSON 对象"),
        )),
    }
}

/// 抽取可选的蓝图 JSON 文档：支持 null/缺省、JSON 字符串或 JSON 对象。
pub(super) fn opt_json_str(args: &Value, key: &str) -> Result<Option<String>, RpcError> {
    let Some(val) = args.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(s.clone()))
            }
        }
        Value::Object(_) => serde_json::to_string(val)
            .map(Some)
            .map_err(|e| RpcError::new(INVALID_PARAMS, format!("{key} 序列化失败: {e}"))),
        _ => Err(RpcError::new(
            INVALID_PARAMS,
            format!("参数 {key} 必须是 JSON 字符串或 JSON 对象"),
        )),
    }
}

/// 蓝图只读工具（`write: false`）。
pub(super) fn read_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "blueprint_list",
            title: "列出蓝图",
            description: "列出当前仓库的全部蓝图（含 id、名称、是否默认、schema_version 与更新时间）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "blueprint_get",
            title: "读取蓝图",
            description: "按 blueprintId 读取当前仓库中指定蓝图的完整 JSON 文档字符串。",
            write: false,
            schema: object(
                json!({ "blueprintId": string("蓝图 ID。") }),
                &["blueprintId"],
            ),
        },
        ToolSpec {
            name: "blueprint_get_default",
            title: "读取默认蓝图",
            description: "读取当前仓库默认蓝图的完整 JSON 文档字符串；未设置默认蓝图时返回 null。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "blueprint_validate",
            title: "校验蓝图",
            description: "校验一份蓝图 JSON 文档，返回硬错误 errors（非空则无法保存）与未接通软告警 warnings。",
            write: false,
            schema: object(
                json!({
                    "blueprintJson": json_doc_schema("待校验的蓝图文档（JSON 字符串或对象）。"),
                }),
                &["blueprintJson"],
            ),
        },
        ToolSpec {
            name: "blueprint_template_list",
            title: "列出蓝图模板",
            description: "列出应用级可用的全部蓝图模板（id、名称、简介与 schema_version）。",
            write: false,
            schema: object(json!({}), &[]),
        },
        ToolSpec {
            name: "blueprint_current_layer_get",
            title: "读取当前蓝图层",
            description: "读取当前仓库持久化记录的当前界面层 key（未设置返回 null）。",
            write: false,
            schema: object(json!({}), &[]),
        },
    ]
}

/// 蓝图写工具（`write: true`，受 `mcp.allowWrite` 约束）。
pub(super) fn write_tools() -> Vec<ToolSpec> {
    vec![
        ToolSpec {
            name: "blueprint_create",
            title: "新建蓝图",
            description: "在当前仓库新建蓝图：可传 blueprintJson（自动校验）、fromTemplateId（从模板复制），或两者皆空从空图起步。保存后自动广播热更新。",
            write: true,
            schema: object(
                json!({
                    "name": string("蓝图名称（不能为空）。"),
                    "fromTemplateId": string("可选：从哪个全局模板 ID 复制。"),
                    "blueprintJson": json_doc_schema("可选：初始蓝图文档（JSON 字符串或对象），优先级高于 fromTemplateId。"),
                }),
                &["name"],
            ),
        },
        ToolSpec {
            name: "blueprint_save",
            title: "保存蓝图",
            description: "校验并保存指定蓝图的完整 JSON 文档（可选同时改名）。保存成功后自动广播热更新到桌面端。",
            write: true,
            schema: object(
                json!({
                    "blueprintId": string("目标蓝图 ID。"),
                    "name": string("可选：新的蓝图名称；缺省沿用原名称。"),
                    "blueprintJson": json_doc_schema("完整蓝图文档（JSON 字符串或对象）。"),
                }),
                &["blueprintId", "blueprintJson"],
            ),
        },
        ToolSpec {
            name: "blueprint_delete",
            title: "删除蓝图",
            description: "删除当前仓库中指定的蓝图，并广播热更新。",
            write: true,
            schema: object(
                json!({ "blueprintId": string("要删除的蓝图 ID。") }),
                &["blueprintId"],
            ),
        },
        ToolSpec {
            name: "blueprint_set_default",
            title: "设为默认蓝图",
            description: "将指定蓝图设为当前仓库的默认蓝图，并立即热更新生效。",
            write: true,
            schema: object(
                json!({ "blueprintId": string("目标蓝图 ID。") }),
                &["blueprintId"],
            ),
        },
        ToolSpec {
            name: "blueprint_template_install",
            title: "安装蓝图模板",
            description: "把全局蓝图模板复制安装为当前仓库的一份新蓝图，并广播热更新。",
            write: true,
            schema: object(
                json!({
                    "templateId": string("全局蓝图模板 ID。"),
                    "name": string("可选：安装后的蓝图名称；缺省使用模板 ID。"),
                }),
                &["templateId"],
            ),
        },
        ToolSpec {
            name: "blueprint_current_layer_set",
            title: "设置当前蓝图层",
            description: "设置并持久化当前仓库的当前界面层 key。",
            write: true,
            schema: object(json!({ "layerKey": string("目标层 key。") }), &["layerKey"]),
        },
        ToolSpec {
            name: "blueprint_export",
            title: "导出蓝图",
            description: "将指定蓝图序列化为格式化 JSON 字符串；若提供 path 则同时写入目标本地文件。",
            write: true,
            schema: object(
                json!({
                    "blueprintId": string("目标蓝图 ID。"),
                    "path": string("可选：导出目标文件绝对路径。"),
                }),
                &["blueprintId"],
            ),
        },
    ]
}

/// 分发执行蓝图工具；非蓝图工具返回 `None`。
pub(super) fn call(
    app: &tauri::AppHandle,
    repo_id: String,
    name: &str,
    args: &Value,
) -> Option<Result<Result<Value, String>, RpcError>> {
    let state = app.state::<AppState>();
    match name {
        "blueprint_list" => Some(Ok(
            flatten(blueprint::blueprint_list(repo_id, state)).and_then(to_json)
        )),
        "blueprint_get" => {
            let blueprint_id = match req_str(args, "blueprintId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            Some(Ok(flatten(blueprint::blueprint_get(
                repo_id,
                blueprint_id,
                state,
            ))
            .and_then(to_json)))
        }
        "blueprint_get_default" => Some(Ok(flatten(blueprint::blueprint_get_default(
            repo_id, state,
        ))
        .and_then(to_json))),
        "blueprint_validate" => {
            let blueprint_json = match req_json_str(args, "blueprintJson") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            Some(Ok(flatten(blueprint::blueprint_validate(
                repo_id,
                blueprint_json,
                state,
            ))
            .and_then(to_json)))
        }
        "blueprint_template_list" => Some(Ok(
            flatten(blueprint::blueprint_template_list(state)).and_then(to_json)
        )),
        "blueprint_current_layer_get" => Some(Ok(flatten(blueprint::blueprint_current_layer_get(
            repo_id, state,
        ))
        .and_then(to_json))),
        "blueprint_create" => {
            let bp_name = match req_str(args, "name") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let from_template_id = opt_str(args, "fromTemplateId");
            let blueprint_json = match opt_json_str(args, "blueprintJson") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            Some(Ok(flatten(blueprint::blueprint_create(
                repo_id,
                bp_name,
                from_template_id,
                blueprint_json,
                state,
                app.clone(),
            ))
            .and_then(to_json)))
        }
        "blueprint_save" => {
            let blueprint_id = match req_str(args, "blueprintId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let blueprint_json = match req_json_str(args, "blueprintJson") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let bp_name = opt_str(args, "name");
            Some(Ok(flatten(blueprint::blueprint_save(
                repo_id,
                blueprint_id,
                bp_name,
                blueprint_json,
                state,
                app.clone(),
            ))
            .and_then(to_json)))
        }
        "blueprint_delete" => {
            let blueprint_id = match req_str(args, "blueprintId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            Some(Ok(flatten(blueprint::blueprint_delete(
                repo_id,
                blueprint_id,
                state,
                app.clone(),
            ))
            .map(|()| json!({ "ok": true }))))
        }
        "blueprint_set_default" => {
            let blueprint_id = match req_str(args, "blueprintId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            Some(Ok(flatten(blueprint::blueprint_set_default(
                repo_id,
                blueprint_id,
                state,
                app.clone(),
            ))
            .map(|()| json!({ "ok": true }))))
        }
        "blueprint_template_install" => {
            let template_id = match req_str(args, "templateId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let bp_name = opt_str(args, "name");
            Some(Ok(flatten(blueprint::blueprint_template_install(
                repo_id,
                template_id,
                bp_name,
                state,
                app.clone(),
            ))
            .and_then(to_json)))
        }
        "blueprint_current_layer_set" => {
            let layer_key = match req_str(args, "layerKey") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            Some(Ok(flatten(blueprint::blueprint_current_layer_set(
                repo_id, layer_key, state,
            ))
            .map(|()| json!({ "ok": true }))))
        }
        "blueprint_export" => {
            let blueprint_id = match req_str(args, "blueprintId") {
                Ok(v) => v,
                Err(e) => return Some(Err(e)),
            };
            let path = opt_str(args, "path");
            Some(Ok(flatten(blueprint::blueprint_export(
                repo_id,
                blueprint_id,
                path,
                state,
            ))
            .map(|text| json!({ "blueprint_json": text }))))
        }
        _ => None,
    }
}
