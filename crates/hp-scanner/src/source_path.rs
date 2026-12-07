//! 媒体源**根目录**的三态判定（D258）：在线 / 路径被删除 / 源离线。
//!
//! ## 为什么是三态而不是两态
//!
//! D256 的启动期完整性检查与 D233 的扫描收尾都只需要判一件事：**"这个源的根目录还在不在"**。
//! 两者此前都把它当成**二态**——不在就整源跳过（当作源离线）。于是「文件夹被删掉」与
//! 「移动硬盘没插」被当成同一件事：前者是**该清的陈旧索引**，后者是**该等的离线盘**。
//!
//! 混在一起的后果正是开发数据里那一幕：「音乐」源的根目录
//! `F:\billfish资源库\音频\音乐\音乐` 已被删除（父目录 `F:\billfish资源库\音频\音乐`
//! 还在），于是启动检查整源跳过（诊断日志里的「跳过源 1」正是它），扫描则在
//! `scanner.rs` 的 `!root.exists()` 处直接报错返回——**两条路都到不了缺失清理**，
//! 那 256 行旧索引永远停在 `missing_status = 0`，界面照常显示一排点不开的空格子。
//!
//! ## 判据只有一条：**父目录还在不在**
//!
//! - 根目录在 → [`SourceRootState::Available`]；
//! - 根目录不在、**父目录还在** → [`SourceRootState::Deleted`]（路径被删除 / 被移走）；
//! - 根目录不在、**父目录也不在** → [`SourceRootState::Offline`]（盘没插、网没连）。
//!
//! 这条判据与回填任务里已有的那句「父目录在、文件不在 ⇒ 文件确实被删了」
//! （`commands/file/task.rs`）**同一条口径**——同一个问题只该有一个答案。
//!
//! ## 为什么「路径被删」不能直接删行
//!
//! 根目录没了，库里的行**很可能只是搬走了**：开发数据的「音乐」源有 228 行的文件
//! 在磁盘上仍然存在（只是换了位置），靠扫描的移动识别（内容哈希一致 + 旧路径已消失）
//! 还能接回原行，连同标签 / 评分 / 相册成员一起保住。因此**路径被删时只置位、
//! 不删行**；真删留到「重新定位」之后、源根目录重新可用时的那一轮扫描。

use std::path::Path;

/// 媒体源根目录的三态。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SourceRootState {
    /// 根目录在（是个目录）：源在线，可遍历、可校验。
    Available,
    /// 根目录不在，但**父目录还在**：路径被删除（文件夹被删掉或被移走）。
    Deleted,
    /// 根目录不在，**父目录也不在**：源离线（移动盘没插、网络盘没连、U 盘拔掉）。
    Offline,
}

impl SourceRootState {
    /// 稳定字符串（前端与诊断日志共用；**不是**面向用户的文案——那走 i18n）。
    pub fn as_str(self) -> &'static str {
        match self {
            SourceRootState::Available => "available",
            SourceRootState::Deleted => "deleted",
            SourceRootState::Offline => "offline",
        }
    }
}

/// 判定媒体源根目录的三态（判据见模块文档）。
///
/// 空路径按**离线**处理：它不是"路径被删"，而是"这个源从来没配过有效路径"，
/// 按离线处理等于"什么都不动"，是最保守的一侧。
pub fn classify_source_root(local_path: &str) -> SourceRootState {
    let trimmed = local_path.trim();
    if trimmed.is_empty() {
        return SourceRootState::Offline;
    }
    let path = Path::new(trimmed);
    if path.is_dir() {
        return SourceRootState::Available;
    }
    // 根目录不在。父目录还在 ⇒ 路径被删除（文件夹被删掉或被移走）；
    // 父目录也不在 ⇒ 源离线（移动盘没插、网络盘没连、U 盘拔掉）。
    match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() && parent.is_dir() => {
            SourceRootState::Deleted
        }
        _ => SourceRootState::Offline,
    }
}

#[cfg(test)]
mod tests {
    use super::{SourceRootState, classify_source_root};

    #[test]
    fn existing_directory_is_available() {
        let tmp = tempfile::tempdir().expect("临时目录");
        assert_eq!(
            classify_source_root(tmp.path().to_str().unwrap()),
            SourceRootState::Available
        );
    }

    #[test]
    fn missing_child_under_existing_parent_is_deleted() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let child = tmp.path().join("已删除的文件夹");
        assert_eq!(
            classify_source_root(child.to_str().unwrap()),
            SourceRootState::Deleted,
            "父目录还在 ⇒ 路径被删除（不是源离线）"
        );
    }

    #[test]
    fn missing_parent_chain_is_offline() {
        let tmp = tempfile::tempdir().expect("临时目录");
        // 父目录也不在 ⇒ 源离线（移动盘没插 / 网络盘没连）。
        let deep = tmp.path().join("盘没了").join("子目录");
        assert_eq!(
            classify_source_root(deep.to_str().unwrap()),
            SourceRootState::Offline
        );
    }

    #[test]
    fn empty_path_is_offline() {
        assert_eq!(classify_source_root(""), SourceRootState::Offline);
        assert_eq!(classify_source_root("   "), SourceRootState::Offline);
    }

    #[test]
    fn state_strings_are_stable() {
        assert_eq!(SourceRootState::Available.as_str(), "available");
        assert_eq!(SourceRootState::Deleted.as_str(), "deleted");
        assert_eq!(SourceRootState::Offline.as_str(), "offline");
    }
}
