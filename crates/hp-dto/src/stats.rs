//! `stats.*` 域的跨层 DTO（数据统计面板与 MCP 命令共享）。

use serde::Serialize;
use ts_rs::TS;

/// 媒体类型聚合项。
#[derive(Serialize, TS, Clone)]
pub struct StatsMediaTypeItem {
    pub media_type: String,
    #[ts(type = "number")]
    pub count: i64,
    #[ts(type = "number")]
    pub size_bytes: i64,
}

/// 近期活动摘要（今日 / 近 7 天）。
#[derive(Serialize, TS, Clone)]
pub struct StatsRecentActivity {
    #[ts(type = "number")]
    pub imported_count: i64,
    #[ts(type = "number")]
    pub audio_seconds: i64,
    #[ts(type = "number")]
    pub video_seconds: i64,
    #[ts(type = "number")]
    pub program_seconds: i64,
}

/// `stats_overview` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct StatsOverviewResult {
    #[ts(type = "number")]
    pub total_files: i64,
    #[ts(type = "number")]
    pub total_size_bytes: i64,
    #[ts(type = "number")]
    pub missing_files: i64,
    #[ts(type = "number")]
    pub source_count: i64,
    #[ts(type = "number")]
    pub album_count: i64,
    #[ts(type = "number")]
    pub tag_count: i64,
    #[ts(type = "number")]
    pub tagged_file_count: i64,
    #[ts(type = "number")]
    pub rated_file_count: i64,
    #[ts(type = "number")]
    pub marked_file_count: i64,
    #[ts(type = "number")]
    pub annotation_count: i64,
    #[ts(type = "number")]
    pub audio_play_seconds: i64,
    #[ts(type = "number")]
    pub audio_play_count: i64,
    #[ts(type = "number")]
    pub video_play_seconds: i64,
    #[ts(type = "number")]
    pub video_play_count: i64,
    #[ts(type = "number")]
    pub program_count: i64,
    #[ts(type = "number")]
    pub program_launch_count: i64,
    #[ts(type = "number")]
    pub program_run_seconds: i64,
    #[ts(type = "number")]
    pub program_estimated_seconds: i64,
    pub media_type_breakdown: Vec<StatsMediaTypeItem>,
    pub today: StatsRecentActivity,
    pub recent_7d: StatsRecentActivity,
}

/// 时间序列分桶内的细分项。
#[derive(Serialize, TS, Clone)]
pub struct StatsBucketBreakdown {
    pub key: String,
    #[ts(type = "number")]
    pub count: i64,
    #[ts(type = "number")]
    pub value: i64,
}

/// 时间序列单个数据点。
#[derive(Serialize, TS, Clone)]
pub struct StatsTimeseriesPoint {
    pub bucket: String,
    #[ts(type = "number")]
    pub count: i64,
    #[ts(type = "number")]
    pub value: i64,
    #[ts(type = "number")]
    pub secondary_value: i64,
    pub breakdown: Vec<StatsBucketBreakdown>,
}

/// `stats_timeseries` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct StatsTimeseriesResult {
    pub category: String,
    pub granularity: String,
    pub points: Vec<StatsTimeseriesPoint>,
}

/// 日历单日汇总项。
#[derive(Serialize, TS, Clone)]
pub struct StatsCalendarDay {
    pub date: String,
    #[ts(type = "number")]
    pub import_count: i64,
    #[ts(type = "number")]
    pub audio_seconds: i64,
    #[ts(type = "number")]
    pub audio_count: i64,
    #[ts(type = "number")]
    pub video_seconds: i64,
    #[ts(type = "number")]
    pub program_seconds: i64,
    #[ts(type = "number")]
    pub program_count: i64,
    #[ts(type = "number")]
    pub annotation_count: i64,
    #[ts(type = "number")]
    pub score: i64,
}

/// `stats_calendar` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct StatsCalendarResult {
    pub category: String,
    pub days: Vec<StatsCalendarDay>,
}

/// 星期 × 小时热力单元格。
#[derive(Serialize, TS, Clone)]
pub struct StatsWeekdayHourCell {
    #[ts(type = "number")]
    pub weekday: i64,
    #[ts(type = "number")]
    pub hour: i64,
    #[ts(type = "number")]
    pub count: i64,
    #[ts(type = "number")]
    pub value: i64,
}

/// 单日下钻：导入文件项。
#[derive(Serialize, TS, Clone)]
pub struct StatsDayImportedFile {
    pub file_id: String,
    pub relative_path: String,
    pub media_type: String,
    #[ts(type = "number")]
    pub size: i64,
    pub imported_at: String,
}

/// 单日下钻：播放汇总项。
#[derive(Serialize, TS, Clone)]
pub struct StatsDayPlaySession {
    pub file_id: String,
    pub relative_path: String,
    #[ts(type = "number")]
    pub duration_seconds: i64,
    #[ts(type = "number")]
    pub play_count: i64,
    pub last_played_at: String,
}

/// 单日下钻：程序运行项。
#[derive(Serialize, TS, Clone)]
pub struct StatsDayProgramRun {
    pub run_id: String,
    pub file_id: String,
    pub display_name: String,
    pub relative_path: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    #[ts(type = "number")]
    pub seconds: i64,
    pub estimated: bool,
}

/// `stats_day_detail` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct StatsDayDetailResult {
    pub date: String,
    #[ts(type = "number")]
    pub imported_total: i64,
    pub imported_by_type: Vec<StatsMediaTypeItem>,
    pub imported_files: Vec<StatsDayImportedFile>,
    pub audio_sessions: Vec<StatsDayPlaySession>,
    pub video_sessions: Vec<StatsDayPlaySession>,
    pub program_runs: Vec<StatsDayProgramRun>,
    #[ts(type = "number")]
    pub annotation_count: i64,
}

/// 排行榜 / 分布项。
#[derive(Serialize, TS, Clone)]
pub struct StatsRankingItem {
    pub id: String,
    pub label: String,
    pub sub_label: Option<String>,
    #[ts(type = "number")]
    pub count: i64,
    #[ts(type = "number")]
    pub value: i64,
    #[ts(type = "number")]
    pub secondary_value: i64,
    pub last_at: Option<String>,
}

/// `stats_ranking` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct StatsRankingResult {
    pub kind: String,
    pub items: Vec<StatsRankingItem>,
}

/// `stats_record_playback` 返回体。
#[derive(Serialize, TS, Clone)]
pub struct StatsRecordPlaybackResult {
    pub session_id: String,
}
