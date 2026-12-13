//! 数据统计命令桥接（`stats.*`）：总览、时间序列、日历、时段热力图、单日下钻、排行与播放记录。

use tauri::State;

use crate::AppState;
use crate::commands::shared::{ApiResponse, api_from_hp, with_repo, with_repo_mut};
use hp_dto::{
    StatsBucketBreakdown, StatsCalendarDay, StatsCalendarResult, StatsDayDetailResult,
    StatsDayImportedFile, StatsDayPlaySession, StatsDayProgramRun, StatsMediaTypeItem,
    StatsOverviewResult, StatsRankingItem, StatsRankingResult, StatsRecentActivity,
    StatsRecordPlaybackResult, StatsTimeseriesPoint, StatsTimeseriesResult, StatsWeekdayHourCell,
};

fn today_and_week_start() -> (String, String) {
    let now = hp_core::time::now_iso();
    let today = now.get(..10).unwrap_or("1970-01-01").to_string();
    (today.clone(), today)
}

/// `stats.overview`：获取当前仓库的综合统计总览。
#[tauri::command]
pub(crate) fn stats_overview(
    repo_id: String,
    state: State<AppState>,
) -> ApiResponse<StatsOverviewResult> {
    let (today_date, week_start_date) = today_and_week_start();
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let data = db.stats_overview(&today_date, &week_start_date)?;
        Ok(StatsOverviewResult {
            total_files: data.total_files,
            total_size_bytes: data.total_size_bytes,
            missing_files: data.missing_files,
            source_count: data.source_count,
            album_count: data.album_count,
            tag_count: data.tag_count,
            tagged_file_count: data.tagged_file_count,
            rated_file_count: data.rated_file_count,
            marked_file_count: data.marked_file_count,
            annotation_count: data.annotation_count,
            audio_play_seconds: data.audio_play_seconds,
            audio_play_count: data.audio_play_count,
            video_play_seconds: data.video_play_seconds,
            video_play_count: data.video_play_count,
            program_count: data.program_count,
            program_launch_count: data.program_launch_count,
            program_run_seconds: data.program_run_seconds,
            program_estimated_seconds: data.program_estimated_seconds,
            media_type_breakdown: data
                .media_type_breakdown
                .into_iter()
                .map(|m| StatsMediaTypeItem {
                    media_type: m.media_type,
                    count: m.count,
                    size_bytes: m.size_bytes,
                })
                .collect(),
            today: StatsRecentActivity {
                imported_count: data.today.imported_count,
                audio_seconds: data.today.audio_seconds,
                video_seconds: data.today.video_seconds,
                program_seconds: data.today.program_seconds,
            },
            recent_7d: StatsRecentActivity {
                imported_count: data.recent_7d.imported_count,
                audio_seconds: data.recent_7d.audio_seconds,
                video_seconds: data.recent_7d.video_seconds,
                program_seconds: data.recent_7d.program_seconds,
            },
        })
    }))
}

/// `stats.timeseries`：按分类与粒度查询时间序列数据。
#[tauri::command]
pub(crate) fn stats_timeseries(
    repo_id: String,
    category: String,
    granularity: String,
    start_date: Option<String>,
    end_date: Option<String>,
    media_types: Option<Vec<String>>,
    state: State<AppState>,
) -> ApiResponse<StatsTimeseriesResult> {
    let types = media_types.unwrap_or_default();
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let rows = db.stats_timeseries(
            &category,
            &granularity,
            start_date.as_deref(),
            end_date.as_deref(),
            &types,
        )?;
        Ok(StatsTimeseriesResult {
            category,
            granularity,
            points: rows
                .into_iter()
                .map(|p| StatsTimeseriesPoint {
                    bucket: p.bucket,
                    count: p.count,
                    value: p.value,
                    secondary_value: p.secondary_value,
                    breakdown: p
                        .breakdown
                        .into_iter()
                        .map(|b| StatsBucketBreakdown {
                            key: b.key,
                            count: b.count,
                            value: b.value,
                        })
                        .collect(),
                })
                .collect(),
        })
    }))
}

/// `stats.calendar`：获取日历每日汇总。
#[tauri::command]
pub(crate) fn stats_calendar(
    repo_id: String,
    category: String,
    start_date: Option<String>,
    end_date: Option<String>,
    state: State<AppState>,
) -> ApiResponse<StatsCalendarResult> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let rows = db.stats_calendar(&category, start_date.as_deref(), end_date.as_deref())?;
        Ok(StatsCalendarResult {
            category,
            days: rows
                .into_iter()
                .map(|d| StatsCalendarDay {
                    date: d.date,
                    import_count: d.import_count,
                    audio_seconds: d.audio_seconds,
                    audio_count: d.audio_count,
                    video_seconds: d.video_seconds,
                    program_seconds: d.program_seconds,
                    program_count: d.program_count,
                    annotation_count: d.annotation_count,
                    score: d.score,
                })
                .collect(),
        })
    }))
}

/// `stats.heatmap`：获取星期 × 小时时段热力图数据。
#[tauri::command]
pub(crate) fn stats_heatmap(
    repo_id: String,
    category: String,
    start_date: Option<String>,
    end_date: Option<String>,
    state: State<AppState>,
) -> ApiResponse<Vec<StatsWeekdayHourCell>> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let rows =
            db.stats_weekday_hour_heatmap(&category, start_date.as_deref(), end_date.as_deref())?;
        Ok(rows
            .into_iter()
            .map(|c| StatsWeekdayHourCell {
                weekday: c.weekday,
                hour: c.hour,
                count: c.count,
                value: c.value,
            })
            .collect())
    }))
}

/// `stats.dayDetail`：查询指定日期（`YYYY-MM-DD`）的活动明细。
#[tauri::command]
pub(crate) fn stats_day_detail(
    repo_id: String,
    date: String,
    state: State<AppState>,
) -> ApiResponse<StatsDayDetailResult> {
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let d = db.stats_day_detail(&date)?;
        Ok(StatsDayDetailResult {
            date: d.date,
            imported_total: d.imported_total,
            imported_by_type: d
                .imported_by_type
                .into_iter()
                .map(|m| StatsMediaTypeItem {
                    media_type: m.media_type,
                    count: m.count,
                    size_bytes: m.size_bytes,
                })
                .collect(),
            imported_files: d
                .imported_files
                .into_iter()
                .map(|f| StatsDayImportedFile {
                    file_id: f.file_id,
                    relative_path: f.relative_path,
                    media_type: f.media_type,
                    size: f.size,
                    imported_at: f.imported_at,
                })
                .collect(),
            audio_sessions: d
                .audio_sessions
                .into_iter()
                .map(|s| StatsDayPlaySession {
                    file_id: s.file_id,
                    relative_path: s.relative_path,
                    duration_seconds: s.duration_seconds,
                    play_count: s.play_count,
                    last_played_at: s.last_played_at,
                })
                .collect(),
            video_sessions: d
                .video_sessions
                .into_iter()
                .map(|s| StatsDayPlaySession {
                    file_id: s.file_id,
                    relative_path: s.relative_path,
                    duration_seconds: s.duration_seconds,
                    play_count: s.play_count,
                    last_played_at: s.last_played_at,
                })
                .collect(),
            program_runs: d
                .program_runs
                .into_iter()
                .map(|r| StatsDayProgramRun {
                    run_id: r.run_id,
                    file_id: r.file_id,
                    display_name: r.display_name,
                    relative_path: r.relative_path,
                    started_at: r.started_at,
                    ended_at: r.ended_at,
                    seconds: r.seconds,
                    estimated: r.estimated,
                })
                .collect(),
            annotation_count: d.annotation_count,
        })
    }))
}

/// `stats.ranking`：排行榜与分布数据。
#[tauri::command]
pub(crate) fn stats_ranking(
    repo_id: String,
    kind: String,
    start_date: Option<String>,
    end_date: Option<String>,
    limit: Option<i64>,
    state: State<AppState>,
) -> ApiResponse<StatsRankingResult> {
    let lim = limit.unwrap_or(20);
    api_from_hp(with_repo(&state, &repo_id, |db| {
        let rows = db.stats_ranking(&kind, start_date.as_deref(), end_date.as_deref(), lim)?;
        Ok(StatsRankingResult {
            kind,
            items: rows
                .into_iter()
                .map(|r| StatsRankingItem {
                    id: r.id,
                    label: r.label,
                    sub_label: r.sub_label,
                    count: r.count,
                    value: r.value,
                    secondary_value: r.secondary_value,
                    last_at: r.last_at,
                })
                .collect(),
        })
    }))
}

/// `stats.recordPlayback`：记录一条音视频播放会话。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn stats_record_playback(
    repo_id: String,
    file_id: String,
    media_type: String,
    started_at: String,
    ended_at: String,
    duration_seconds: i64,
    completed: bool,
    state: State<AppState>,
) -> ApiResponse<StatsRecordPlaybackResult> {
    api_from_hp(with_repo_mut(&state, &repo_id, |db| {
        let session_id = db.record_media_play_session(
            &file_id,
            &media_type,
            &started_at,
            &ended_at,
            duration_seconds,
            completed,
        )?;
        Ok(StatsRecordPlaybackResult { session_id })
    }))
}
