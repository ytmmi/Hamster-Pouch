//! MCP 工具表：聚合注册（`tools/list`）与统一执行分发（`tools/call`）。
//!
//! ## 与 Tauri 命令的关系
//!
//! 这里**不重写业务逻辑**：每个工具都是对既有 `#[tauri::command]` 函数的
//! 直接调用（`#[tauri::command]` 只生成胶水代码，原函数本身照常可调）。
//! 因此 MCP 与界面看到的是**同一套语义、同一套错误串**。
//!
//! ## 字段命名
//!
//! 工具**入参**用 camelCase（与前端 `invoke` 口径一致），
//! 工具**结果**是既有命令返回体的原样 JSON（`docs/spec/shared-types.md`）。
//!
//! ## 读写分档
//!
//! [`ToolSpec::write`] 为 `true` 的工具只有在设置项 `mcp.allowWrite` 打开时
//! 才可执行；只读工具不受该开关影响（但仍需 `mcp.enabled` + token）。

use serde_json::{Value, json};
use tauri::Manager;

use super::jsonrpc::{INTERNAL_ERROR, INVALID_PARAMS, RpcError};
use crate::AppState;
use crate::commands::shared::ApiResponse;

/// 一个工具的定义。
pub(crate) struct ToolSpec {
    /// 工具名（LLM 可见，全局唯一）。
    pub(crate) name: &'static str,
    /// 人类可读标题。
    pub(crate) title: &'static str,
    /// 用途说明（LLM 靠它决定何时调用，必须写清副作用）。
    pub(crate) description: &'static str,
    /// 是否属于写操作（受 `mcp.allowWrite` 约束）。
    pub(crate) write: bool,
    /// JSON Schema 形状的入参声明。
    pub(crate) schema: Value,
}

/// 组装一个 `type: object` 的入参声明。
pub(super) fn object(props: Value, required: &[&str]) -> Value {
    json!({
        "type": "object",
        "properties": props,
        "required": required,
        "additionalProperties": false,
    })
}

/// 字符串参数声明。
pub(super) fn string(desc: &str) -> Value {
    json!({ "type": "string", "description": desc })
}

/// 字符串数组参数声明。
pub(super) fn string_array(desc: &str) -> Value {
    json!({ "type": "array", "items": { "type": "string" }, "description": desc })
}

/// 整数参数声明。
pub(super) fn integer(desc: &str) -> Value {
    json!({ "type": "integer", "description": desc })
}

/// 浮点参数声明。
pub(super) fn number(desc: &str) -> Value {
    json!({ "type": "number", "description": desc })
}

/// 布尔参数声明。
pub(super) fn boolean(desc: &str) -> Value {
    json!({ "type": "boolean", "description": desc })
}

/// 全部工具（顺序即 `tools/list` 的展示顺序：先只读、后写）。
pub(crate) fn list() -> Vec<ToolSpec> {
    let mut specs = Vec::new();
    // 1. 只读工具
    specs.extend(super::repo_source_tools::read_tools());
    specs.extend(super::file_color_tools::read_tools());
    specs.extend(super::album_tag_tools::read_tools());
    specs.extend(super::book_tools::read_tools());
    specs.extend(super::work_tools::read_tools());
    specs.extend(super::music_tools::read_tools());
    specs.extend(super::program_tools::read_tools());
    specs.extend(super::stats_plugin_tools::read_tools());
    specs.extend(super::player_tools::read_tools());
    specs.extend(super::ui_tools::read_tools());
    specs.extend(super::blueprint_tools::read_tools());
    specs.extend(super::layout_tools::read_tools());
    // 2. 写工具
    specs.extend(super::repo_source_tools::write_tools());
    specs.extend(super::file_color_tools::write_tools());
    specs.extend(super::album_tag_tools::write_tools());
    specs.extend(super::book_tools::write_tools());
    specs.extend(super::work_tools::write_tools());
    specs.extend(super::music_tools::write_tools());
    specs.extend(super::program_tools::write_tools());
    specs.extend(super::stats_plugin_tools::write_tools());
    specs.extend(super::player_tools::write_tools());
    specs.extend(super::ui_tools::write_tools());
    specs.extend(super::blueprint_tools::write_tools());
    specs.extend(super::layout_tools::write_tools());
    specs
}

/// 不要求当前已打开仓库的应用级/全局级工具。
fn allows_empty_repo(name: &str) -> bool {
    matches!(
        name,
        "repo_list"
            | "repo_current"
            | "repo_get_default"
            | "repo_create"
            | "repo_open"
            | "repo_close"
            | "repo_rename"
            | "repo_backup"
            | "repo_set_default"
            | "task_status"
            | "task_cancel"
            | "task_pause"
            | "task_resume"
            | "setting_list"
            | "setting_get"
            | "setting_set"
            | "setting_reset"
            | "app_info"
            | "layout_list"
            | "layout_get"
            | "layout_get_default"
            | "layout_blueprints"
            | "layout_save"
            | "layout_rename"
            | "layout_delete"
            | "layout_set_blueprints"
            | "layout_set_default"
            | "layout_export"
            | "layout_import"
            | "blueprint_template_list"
            | "plugin_list"
            | "plugin_discover"
            | "plugin_catalog"
            | "plugin_versions"
            | "python_runtime_status"
            | "python_runtime_selftest"
            | "tag_dict_suggest"
            | "taglib_status"
            | "ai_config_list"
            | "panel_focus"
            | "player_close_session"
            | "player_control"
            | "music_control"
    )
}

/// 展开 `ApiResponse<T>` 为 `Result<T, String>`。
pub(super) fn flatten<T>(resp: ApiResponse<T>) -> Result<T, String> {
    if resp.ok {
        resp.data
            .ok_or_else(|| "命令成功但没有返回数据".to_string())
    } else {
        let err = resp.error.unwrap_or(crate::commands::shared::ApiError {
            code: "io".into(),
            message: "命令失败但没有给出原因".into(),
            details: None,
        });
        Err(format!("{}: {}", err.code, err.message))
    }
}

/// 展开返回 `()` 的 `ApiResponse<()>`（允许 `data` 为 `None`）。
pub(super) fn flatten_unit(resp: ApiResponse<()>) -> Result<(), String> {
    if resp.ok {
        Ok(())
    } else {
        let err = resp.error.unwrap_or(crate::commands::shared::ApiError {
            code: "io".into(),
            message: "命令失败但没有给出原因".into(),
            details: None,
        });
        Err(format!("{}: {}", err.code, err.message))
    }
}

/// 序列化命令返回体。
pub(super) fn to_json<T: serde::Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|e| format!("序列化失败: {e}"))
}

/// 驱动一个 `ApiAsync<T>` 命令（MCP 传输线程不在 tokio 上下文里）。
pub(super) fn block_on_async<T, F>(future: F) -> Result<Value, String>
where
    T: serde::Serialize,
    F: std::future::Future<Output = crate::commands::shared::ApiAsync<T>>,
{
    let response = tauri::async_runtime::block_on(future).map_err(|err| {
        err.error
            .map(|e| format!("{}: {}", e.code, e.message))
            .unwrap_or_else(|| "命令失败但没有给出原因".to_string())
    })?;
    flatten(response).and_then(to_json)
}

/// 驱动返回 `()` 的 `ApiAsync<()>` 命令。
pub(super) fn block_on_async_unit<F>(future: F) -> Result<(), String>
where
    F: std::future::Future<Output = crate::commands::shared::ApiAsync<()>>,
{
    let response = tauri::async_runtime::block_on(future).map_err(|err| {
        err.error
            .map(|e| format!("{}: {}", e.code, e.message))
            .unwrap_or_else(|| "命令失败但没有给出原因".to_string())
    })?;
    flatten_unit(response)
}

/// 取一个必填字符串参数。
pub(super) fn req_str(args: &Value, key: &str) -> Result<String, RpcError> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| RpcError::new(INVALID_PARAMS, format!("缺少参数 {key}（字符串）")))
}

/// 取一个必填字符串数组参数（严格校验每项都是字符串）。
pub(super) fn req_str_list(args: &Value, key: &str) -> Result<Vec<String>, RpcError> {
    let array = args
        .get(key)
        .and_then(Value::as_array)
        .ok_or_else(|| RpcError::new(INVALID_PARAMS, format!("缺少参数 {key}（字符串数组）")))?;
    array
        .iter()
        .map(|item| {
            item.as_str()
                .map(str::to_string)
                .ok_or_else(|| RpcError::new(INVALID_PARAMS, format!("{key} 里含有非字符串项")))
        })
        .collect()
}

/// 取一个必填布尔参数。
pub(super) fn req_bool(args: &Value, key: &str) -> Result<bool, RpcError> {
    args.get(key)
        .and_then(Value::as_bool)
        .ok_or_else(|| RpcError::new(INVALID_PARAMS, format!("缺少参数 {key}（布尔值）")))
}

/// 取一个必填整数参数。
pub(super) fn req_i64(args: &Value, key: &str) -> Result<i64, RpcError> {
    args.get(key)
        .and_then(Value::as_i64)
        .ok_or_else(|| RpcError::new(INVALID_PARAMS, format!("缺少参数 {key}（整数）")))
}

/// 取一个必填浮点参数。
pub(super) fn req_f64(args: &Value, key: &str) -> Result<f64, RpcError> {
    args.get(key)
        .and_then(Value::as_f64)
        .ok_or_else(|| RpcError::new(INVALID_PARAMS, format!("缺少参数 {key}（数字）")))
}

/// 取一个可选字符串参数（空串与纯空白按缺省处理）。
pub(super) fn opt_str(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// 取一个可选字符串参数，**保留空串** `Some("")`（用于"传空串可清空"语义）。
pub(super) fn opt_str_keep_empty(args: &Value, key: &str) -> Option<String> {
    args.get(key).and_then(Value::as_str).map(str::to_string)
}

/// 取一个可选字符串数组参数（出现但非数组或含非字符串项时返回错误）。
pub(super) fn opt_str_list(args: &Value, key: &str) -> Result<Option<Vec<String>>, RpcError> {
    let Some(val) = args.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let Some(arr) = val.as_array() else {
        return Err(RpcError::new(
            INVALID_PARAMS,
            format!("参数 {key} 必须是字符串数组"),
        ));
    };
    arr.iter()
        .map(|item| {
            item.as_str()
                .map(str::to_string)
                .ok_or_else(|| RpcError::new(INVALID_PARAMS, format!("{key} 里含有非字符串项")))
        })
        .collect::<Result<Vec<_>, _>>()
        .map(Some)
}

/// 取一个可选整数参数。
pub(super) fn opt_i64(args: &Value, key: &str) -> Option<i64> {
    args.get(key).and_then(Value::as_i64)
}

/// 取一个可选 u32 参数。
pub(super) fn opt_u32(args: &Value, key: &str) -> Option<u32> {
    opt_i64(args, key).and_then(|v| u32::try_from(v).ok())
}

/// 取一个可选 usize 参数。
pub(super) fn opt_usize(args: &Value, key: &str) -> Option<usize> {
    args.get(key)
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
}

/// 取一个可选浮点参数。
pub(super) fn opt_f64(args: &Value, key: &str) -> Option<f64> {
    args.get(key).and_then(Value::as_f64)
}

/// 取一个可选布尔参数。
pub(super) fn opt_bool(args: &Value, key: &str) -> Option<bool> {
    args.get(key).and_then(Value::as_bool)
}

/// 把工具结果序列化成 MCP 的 `content` 数组。
pub(super) fn ok_result(value: &Value) -> Value {
    let text = serde_json::to_string_pretty(value).unwrap_or_else(|_| "null".into());
    json!({
        "content": [ { "type": "text", "text": text } ],
        "isError": false,
    })
}

/// 把业务失败包成 `isError: true` 的工具结果。
pub(super) fn err_result(message: &str) -> Value {
    json!({
        "content": [ { "type": "text", "text": message } ],
        "isError": true,
    })
}

/// 当前仓库 ID（未打开时为 `None`）。
pub(super) fn current_repo(state: &AppState) -> Option<String> {
    crate::commands::shared::current_repo_id(state)
}

/// 执行一个工具。
pub(crate) fn call(
    app: &tauri::AppHandle,
    allow_write: bool,
    name: &str,
    args: &Value,
) -> Result<Value, RpcError> {
    let spec = list().into_iter().find(|spec| spec.name == name);
    let Some(spec) = spec else {
        return Err(RpcError::new(
            super::jsonrpc::METHOD_NOT_FOUND,
            format!("未知工具: {name}"),
        ));
    };
    if spec.write && !allow_write {
        return Ok(err_result(
            "写操作未启用：请在「设置 → MCP → 服务与权限」打开「允许写操作」。",
        ));
    }

    let state = app.state::<AppState>();
    let repo_id = current_repo(&state).unwrap_or_default();
    if repo_id.is_empty() && !allows_empty_repo(name) {
        return Ok(err_result("当前未打开仓库，请先用 repo_open 打开仓库。"));
    }
    let args = if args.is_null() {
        json!({})
    } else {
        args.clone()
    };

    let dispatched = super::repo_source_tools::call(app, repo_id.clone(), name, &args)
        .or_else(|| super::file_color_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::album_tag_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::book_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::work_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::music_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::program_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::stats_plugin_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::player_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::ui_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::blueprint_tools::call(app, repo_id.clone(), name, &args))
        .or_else(|| super::layout_tools::call(app, repo_id, name, &args));

    let Some(res) = dispatched else {
        return Err(RpcError::new(
            INTERNAL_ERROR,
            format!("工具 {name} 有定义但缺少执行分支"),
        ));
    };

    let outcome = res?;
    Ok(match outcome {
        Ok(value) => ok_result(&value),
        Err(message) => err_result(&message),
    })
}

#[cfg(test)]
#[path = "tools_tests.rs"]
mod tests;
