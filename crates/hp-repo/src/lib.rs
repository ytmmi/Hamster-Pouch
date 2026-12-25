//! hp-repo：仓库库（每仓库一个 SQLite 文件）的表结构、迁移清单与各领域仓储。
//!
//! 自 D186 起从 `hp-store` 拆出；D188 起 `hp-store` 已整个删除，调用方直接依赖本 crate，
//! 因此 `hp_repo::RepoDb` 等路径对调用方保持不变。迁移 SQL 在 `crates/hp-repo/migrations/repo/`。

mod ai_undo_repo;
mod album_repo;
mod annotation_repo;
mod blueprint_repo;
mod checkpoint_repo;
mod color_repo;
mod cover_repo;
mod favorite_repo;
mod file_mark_query;
mod file_repo;
mod format_repo;
mod ops_repo;
mod program_repo;
mod purge_repo;
mod rating_repo;
mod repo_db;
mod source_exclusion_repo;
mod source_repo;
mod source_tree;
mod stats_ranking;
mod stats_repo;
mod tag_relation_repo;
mod tag_repo;
mod tag_tree;
mod work_profile_repo;

pub use album_repo::{ALBUM_MEMBERS_MAX_LIMIT, AlbumMemberCursor, AlbumSourceMembers};
pub use annotation_repo::NewAnnotation;
pub use checkpoint_repo::{
    AlbumMemberSnapshotRow, AlbumSnapshotRow, BlueprintSnapshotRow, FileTagSnapshotRow,
    RatingSnapshotRow, RepoStateData, TagSnapshotRow,
};
pub use file_repo::{
    FILE_QUERY_MAX_LIMIT, FileQueryCursor, FileQueryFilter, ScanPrepareRow, SourceFileLocation,
};
pub use hp_pathrule::{
    is_excluded_path, is_under_any_prefix, is_under_prefix, retain_visible_paths,
};
pub use ops_repo::OpsHistoryRow;
pub use program_repo::{NewProgram, ProgramPatch, ProgramRow, ProgramRunRow, ProgramRunSummary};
pub use purge_repo::{PurgePhase, PurgeResult, SourceDataCounts};
pub use repo_db::RepoDb;
pub use source_exclusion_repo::SourceExclusion;
pub use source_tree::{SourceTree, TreeNode, build_source_tree};
pub use stats_repo::{
    BucketBreakdownRow, CalendarDayRow, DayDetailData, DayImportedFileRow, DayPlaySessionRow,
    DayProgramRunRow, MediaTypeStatRow, RankingItemRow, RecentActivityRow, StatsOverviewData,
    TimeseriesPointRow, WeekdayHourCellRow,
};
pub use tag_tree::{TagTree, TagTreeNode, build_tag_tree};
pub use work_profile_repo::{
    NewReadingSession, ReadingSessionRow, ReadingStatsSummary, WorkProfileRow,
};
