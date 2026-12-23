//! 全局配置库：仓库注册表、应用设置、面板布局、插件注册表、AI 配置引用
//! （RFC 0003 / database-schema.md 第 3 节）。

mod ai_assistant_repo;
mod blueprint_template_repo;
mod global_db;
mod plugin_repo;

pub use ai_assistant_repo::{AiCheckpointRow, AiMessageRow, AiSessionRow, NewAiMessage};
pub use global_db::{
    GlobalDb, LayoutPresetRow, RepoRow, SeedOutcome, is_protected_layout,
    is_reserved_default_layout_name,
};
