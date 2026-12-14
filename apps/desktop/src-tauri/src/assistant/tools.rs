//! AI 助手工具注册表、权限分级、沙箱预演与执行桥接（复用 MCP 工具与 layout 命令）。

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::Manager;

use crate::AppState;
use crate::commands::layout;
use crate::commands::shared::{ApiResponse, EmitHp};
use crate::mcp;

use super::llm_client::LlmToolSpec;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PermissionLevel {
    ReadOnly,
    SafeWrite,
    Destructive,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PermissionMode {
    ReadonlyOnly,
    ConfirmWrites,
    AutoAllowSafe,
}

impl PermissionMode {
    pub(crate) fn parse(s: &str) -> Self {
        match s.trim() {
            "readonly_only" => Self::ReadonlyOnly,
            "auto_allow_safe" => Self::AutoAllowSafe,
            _ => Self::ConfirmWrites,
        }
    }
}

pub(crate) fn permission_level_of(tool_name: &str) -> PermissionLevel {
    match tool_name {
        // 破坏性 / 物理文件操作：始终需要人工确认
        "file_trash" | "file_move" | "file_rename" | "file_copy" | "album_delete"
        | "blueprint_delete" | "layout_delete" => PermissionLevel::Destructive,
        // 布局只读
        "layout_list" | "layout_get" | "layout_get_default" | "layout_export" => {
            PermissionLevel::ReadOnly
        }
        // 布局写操作
        "layout_save" | "layout_rename" | "layout_set_default" | "layout_bind_repo"
        | "layout_import" => PermissionLevel::SafeWrite,
        // 其余复用 MCP 工具的 write 标记
        _ => {
            if let Some(spec) = mcp::tools::list().into_iter().find(|s| s.name == tool_name) {
                if spec.write {
                    PermissionLevel::SafeWrite
                } else {
                    PermissionLevel::ReadOnly
                }
            } else {
                PermissionLevel::SafeWrite
            }
        }
    }
}

pub(crate) fn build_sandbox_preview(tool_name: &str, args: &Value) -> String {
    let args_preview = serde_json::to_string(args).unwrap_or_else(|_| "{}".to_string());
    let short_args = if args_preview.len() > 240 {
        format!("{}...", &args_preview[..240])
    } else {
        args_preview
    };
    let level = permission_level_of(tool_name);
    let risk = match level {
        PermissionLevel::ReadOnly => "只读查询",
        PermissionLevel::SafeWrite => "仓库/布局/蓝图写入（可撤销回退）",
        PermissionLevel::Destructive => "高危/文件变更操作（请仔细核对）",
    };
    format!("工具 `{tool_name}` [{risk}] 参数: {short_args}")
}

pub(crate) fn all_tool_specs() -> Vec<LlmToolSpec> {
    let mut out: Vec<LlmToolSpec> = mcp::tools::list()
        .into_iter()
        .map(|s| LlmToolSpec {
            name: s.name.to_string(),
            description: s.description.to_string(),
            parameters: s.schema,
        })
        .collect();

    out.extend([
        LlmToolSpec {
            name: "layout_list".to_string(),
            description: "列出所有应用级布局预设（含名称、层列表与更新时间）。".to_string(),
            parameters: json!({ "type": "object", "properties": {}, "required": [] }),
        },
        LlmToolSpec {
            name: "layout_get".to_string(),
            description: "读取指定名称布局预设的某层 dockview JSON。".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "布局预设名称" },
                    "layerKey": { "type": "string", "description": "可选层 key（如 l_main）" }
                },
                "required": ["name"]
            }),
        },
        LlmToolSpec {
            name: "layout_save".to_string(),
            description: "保存或更新指定名称布局预设的某层 dockview JSON，并自动触发工作区刷新。"
                .to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "布局预设名称" },
                    "layoutJson": { "type": "string", "description": "dockview 布局 JSON 字符串" },
                    "layerKey": { "type": "string", "description": "层 key（如 l_main）" }
                },
                "required": ["name", "layoutJson"]
            }),
        },
        LlmToolSpec {
            name: "layout_rename".to_string(),
            description: "重命名布局预设。".to_string(),
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": { "type": "string" },
                    "newName": { "type": "string" }
                },
                "required": ["name", "newName"]
            }),
        },
        LlmToolSpec {
            name: "layout_delete".to_string(),
            description: "删除布局预设（若为默认或被仓库绑定则拒绝）。".to_string(),
            parameters: json!({
                "type": "object",
                "properties": { "name": { "type": "string" } },
                "required": ["name"]
            }),
        },
        LlmToolSpec {
            name: "layout_set_default".to_string(),
            description: "将指定布局预设设为应用级默认布局。".to_string(),
            parameters: json!({
                "type": "object",
                "properties": { "name": { "type": "string" } },
                "required": ["name"]
            }),
        },
        LlmToolSpec {
            name: "layout_bind_repo".to_string(),
            description: "将指定布局预设绑定到当前仓库（name 为空则解除绑定恢复应用级默认）。"
                .to_string(),
            parameters: json!({
                "type": "object",
                "properties": { "name": { "type": "string" } },
                "required": []
            }),
        },
    ]);
    out
}

fn unwrap_api<T: Serialize>(resp: ApiResponse<T>) -> Result<String, String> {
    if resp.ok {
        serde_json::to_string(&resp.data).map_err(|e| e.to_string())
    } else {
        let msg = resp
            .error
            .map(|e| format!("{}: {}", e.code, e.message))
            .unwrap_or_else(|| "命令执行失败".to_string());
        Err(msg)
    }
}

pub(crate) fn execute_tool(
    app: &tauri::AppHandle,
    name: &str,
    args: &Value,
) -> Result<String, String> {
    let state = app.state::<AppState>();
    let req_str = |key: &str| -> Result<String, String> {
        args.get(key)
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .ok_or_else(|| format!("缺少字符串参数: {key}"))
    };
    let opt_str = |key: &str| -> Option<String> {
        args.get(key)
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
    };

    match name {
        "layout_list" => unwrap_api(layout::layout_list(state)),
        "layout_get" => {
            let n = req_str("name")?;
            let layer = opt_str("layerKey");
            unwrap_api(layout::layout_get(n, layer, state))
        }
        "layout_save" => {
            let n = req_str("name")?;
            let lj = req_str("layoutJson")?;
            let layer = opt_str("layerKey");
            let out = unwrap_api(layout::layout_save(n, lj, layer, None, state))?;
            app.emit_hp("layout.changed", json!({ "source": "ai_assistant" }));
            Ok(out)
        }
        "layout_rename" => {
            let n = req_str("name")?;
            let nn = req_str("newName")?;
            let out = unwrap_api(layout::layout_rename(n, nn, state))?;
            app.emit_hp("layout.changed", json!({ "source": "ai_assistant" }));
            Ok(out)
        }
        "layout_delete" => {
            let n = req_str("name")?;
            let out = unwrap_api(layout::layout_delete(n, state))?;
            app.emit_hp("layout.changed", json!({ "source": "ai_assistant" }));
            Ok(out)
        }
        "layout_set_default" => {
            let n = req_str("name")?;
            let out = unwrap_api(layout::layout_set_default(n, state))?;
            app.emit_hp("layout.changed", json!({ "source": "ai_assistant" }));
            Ok(out)
        }
        "layout_bind_repo" => {
            let repo_id = crate::commands::shared::current_repo_id(&state)
                .ok_or_else(|| "当前未打开仓库".to_string())?;
            let n = opt_str("name");
            let out = unwrap_api(layout::layout_bind_repo(repo_id, n, state))?;
            app.emit_hp("layout.changed", json!({ "source": "ai_assistant" }));
            Ok(out)
        }
        _ => {
            let res = mcp::tools::call(app, true, name, args)
                .map_err(|e| format!("工具调用错误 ({}): {}", e.code, e.message))?;
            let is_err = res
                .get("isError")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let text = res
                .get("content")
                .and_then(|c| c.as_array())
                .and_then(|a| a.first())
                .and_then(|item| item.get("text"))
                .and_then(|t| t.as_str())
                .map(|s| s.to_string())
                .unwrap_or_else(|| serde_json::to_string(&res).unwrap_or_default());
            if is_err {
                Err(text)
            } else {
                if permission_level_of(name) != PermissionLevel::ReadOnly {
                    app.emit_hp(
                        "repo.changed",
                        json!({ "source": "ai_assistant", "tool": name }),
                    );
                }
                Ok(text)
            }
        }
    }
}
