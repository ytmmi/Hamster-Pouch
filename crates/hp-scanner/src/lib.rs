//! hp-scanner：媒体源扫描、变更检测、索引任务；媒体类型判定（扩展名优先 + 内容兜底）。

pub mod data_check;
mod derivatives;
mod manga_folder;
mod media_type;
mod scan_compute;
mod scan_pool;
mod scan_strategy;
mod scan_subtree;
mod scan_task;
mod scanner;
pub mod source_path;
mod walk_data;
mod watcher;

pub use data_check::{
    DATA_FORMAT_VERSION, DataFormatReport, MISSING_STATUS_ROOT_DELETED, MissingSweepReport,
    StartupCheckReport, normalize_data_format, run_startup_check, sweep_missing_index_rows,
};
pub use derivatives::{DerivativePurge, purge_excluded_derivatives};
pub use media_type::{default_file_marks, detect_media_type};
pub use scan_compute::{
    ImageDerivations, ImageProbe, analyze_image, image_pixel_cost, probe_image,
};
pub use scan_pool::{PIXEL_BUDGET_MP, map_bounded, pixel_cost, worker_count};
pub use scan_strategy::{CANDIDATE_MAX_DEPTH, StrategyResolver};
pub use scan_task::DERIVATION_VERSION;
pub use scanner::{
    ArchiveMangaProbe, ScanOptions, ScanOutcome, ScanPhase, ScanProgress, Scanner, file_stat,
};
pub use source_path::{SourceRootState, classify_source_root};
pub use watcher::{
    KnownFile, SourceWatcher, WatchDecision, decide, is_relevant_event, relative_key,
};
