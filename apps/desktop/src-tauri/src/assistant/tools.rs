//! AI 助手工具注册表、权限分级、沙箱预演与执行桥接（100% 复用 MCP 工具）。

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::commands::shared::EmitHp;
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
        // 破坏性 / 物理文件变更 / 系统级动作：始终需要人工确认
        "file_trash"
        | "file_move"
        | "file_rename"
        | "file_copy"
        | "album_delete"
        | "tag_delete"
        | "blueprint_delete"
        | "layout_delete"
        | "program_unregister"
        | "program_launch"
        | "repo_open"
        | "repo_close"
        | "source_mount"
        | "source_unmount"
        | "source_relocate"
        | "file_reveal"
        | "work_reveal"
        | "program_reveal"
        | "plugin_disable"
        | "python_runtime_disable" => PermissionLevel::Destructive,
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
        PermissionLevel::Destructive => "高危/系统或文件变更操作（请仔细核对）",
    };
    format!("工具 `{tool_name}` [{risk}] 参数: {short_args}")
}

pub(crate) fn all_tool_specs() -> Vec<LlmToolSpec> {
    mcp::tools::list()
        .into_iter()
        .map(|s| LlmToolSpec {
            name: s.name.to_string(),
            description: s.description.to_string(),
            parameters: s.schema,
        })
        .collect()
}

fn emits_own_event(tool_name: &str) -> bool {
    matches!(
        tool_name,
        "repo_open"
            | "repo_close"
            | "layout_save"
            | "layout_rename"
            | "layout_delete"
            | "layout_set_blueprints"
            | "layout_set_default"
            | "layout_bind_repo"
            | "layout_import"
            | "panel_focus"
            | "viewer_open"
            | "book_reader_open"
            | "manga_reader_open"
            | "player_play"
            | "player_control"
            | "music_play"
            | "music_control"
    )
}

pub(crate) fn execute_tool(
    app: &tauri::AppHandle,
    name: &str,
    args: &Value,
) -> Result<String, String> {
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
        if permission_level_of(name) != PermissionLevel::ReadOnly && !emits_own_event(name) {
            app.emit_hp(
                "repo.changed",
                json!({ "source": "ai_assistant", "tool": name }),
            );
        }
        Ok(text)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn all_tool_specs_have_no_duplicates() {
        let specs = all_tool_specs();
        let mut seen = HashSet::new();
        for spec in &specs {
            assert!(
                seen.insert(spec.name.as_str()),
                "AI 助手工具表存在重复工具名: {}",
                spec.name
            );
        }
        for expected in [
            "layout_rename",
            "layout_delete",
            "music_play",
            "music_control",
            "program_launch",
            "panel_focus",
            "viewer_open",
            "book_reader_open",
            "manga_reader_open",
        ] {
            assert!(seen.contains(expected), "缺少预期工具: {expected}");
        }
    }

    #[test]
    fn destructive_tools_require_manual_confirmation() {
        for tool in [
            "file_trash",
            "file_move",
            "file_rename",
            "file_copy",
            "album_delete",
            "tag_delete",
            "blueprint_delete",
            "layout_delete",
            "program_unregister",
            "program_launch",
            "repo_open",
            "repo_close",
            "source_mount",
            "source_unmount",
            "source_relocate",
            "file_reveal",
            "work_reveal",
            "program_reveal",
            "plugin_disable",
            "python_runtime_disable",
        ] {
            assert_eq!(
                permission_level_of(tool),
                PermissionLevel::Destructive,
                "{tool} 必须是 Destructive 权限级别"
            );
        }
    }
}
