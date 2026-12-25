//! 仓库数据统计仓储：`files.imported_at`、`media_play_sessions`、`program_runs` 及生态表聚合查询。
//!
//! 所有日期按 ISO-8601 前 10 位（`YYYY-MM-DD`）或前 7 位（`YYYY-MM`）归类；
//! 若时间戳带有本地偏移（如 `+08:00`），前 10 位即本地日期。

use std::collections::BTreeMap;

use hp_core::{HpError, HpResult};
use hp_db::{require_nonempty, store_err, uuid};
use rusqlite::params;

use crate::repo_db::RepoDb;

/// 媒体类型聚合行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaTypeStatRow {
    pub media_type: String,
    pub count: i64,
    pub size_bytes: i64,
}

/// 近期摘要（今日 / 近 7 天）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RecentActivityRow {
    pub imported_count: i64,
    pub audio_seconds: i64,
    pub video_seconds: i64,
    pub program_seconds: i64,
}

/// 仓库统计总览。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StatsOverviewData {
    pub total_files: i64,
    pub total_size_bytes: i64,
    pub missing_files: i64,
    pub source_count: i64,
    pub album_count: i64,
    pub tag_count: i64,
    pub tagged_file_count: i64,
    pub rated_file_count: i64,
    pub marked_file_count: i64,
    pub annotation_count: i64,
    pub audio_play_seconds: i64,
    pub audio_play_count: i64,
    pub video_play_seconds: i64,
    pub video_play_count: i64,
    pub program_count: i64,
    pub program_launch_count: i64,
    pub program_run_seconds: i64,
    pub program_estimated_seconds: i64,
    pub media_type_breakdown: Vec<MediaTypeStatRow>,
    pub today: RecentActivityRow,
    pub recent_7d: RecentActivityRow,
}

/// 时间序列分桶内的细分项（如按媒体类型堆叠）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BucketBreakdownRow {
    pub key: String,
    pub count: i64,
    pub value: i64,
}

/// 时间序列数据点。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TimeseriesPointRow {
    pub bucket: String,
    pub count: i64,
    pub value: i64,
    pub secondary_value: i64,
    pub breakdown: Vec<BucketBreakdownRow>,
}

/// 日历单日汇总行。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CalendarDayRow {
    pub date: String,
    pub import_count: i64,
    pub audio_seconds: i64,
    pub audio_count: i64,
    pub video_seconds: i64,
    pub program_seconds: i64,
    pub program_count: i64,
    pub annotation_count: i64,
    pub score: i64,
}

/// 星期 × 小时热力单元格。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WeekdayHourCellRow {
    /// 0 = 周一 .. 6 = 周日
    pub weekday: i64,
    /// 0..23
    pub hour: i64,
    pub count: i64,
    pub value: i64,
}

/// 单日下钻：导入文件行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayImportedFileRow {
    pub file_id: String,
    pub relative_path: String,
    pub media_type: String,
    pub size: i64,
    pub imported_at: String,
}

/// 单日下钻：音视频播放汇总行（按文件聚合）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayPlaySessionRow {
    pub file_id: String,
    pub relative_path: String,
    pub duration_seconds: i64,
    pub play_count: i64,
    pub last_played_at: String,
}

/// 单日下钻：程序运行明细行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DayProgramRunRow {
    pub run_id: String,
    pub file_id: String,
    pub display_name: String,
    pub relative_path: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub seconds: i64,
    pub estimated: bool,
}

/// 单日下钻完整结果。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DayDetailData {
    pub date: String,
    pub imported_total: i64,
    pub imported_by_type: Vec<MediaTypeStatRow>,
    pub imported_files: Vec<DayImportedFileRow>,
    pub audio_sessions: Vec<DayPlaySessionRow>,
    pub video_sessions: Vec<DayPlaySessionRow>,
    pub program_runs: Vec<DayProgramRunRow>,
    pub annotation_count: i64,
}

/// 排行榜 / 分布项。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RankingItemRow {
    pub id: String,
    pub label: String,
    pub sub_label: Option<String>,
    pub count: i64,
    pub value: i64,
    pub secondary_value: i64,
    pub last_at: Option<String>,
}

pub(super) fn validate_date_opt(date: Option<&str>, field: &str) -> HpResult<Option<String>> {
    match date {
        None => Ok(None),
        Some(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.len() != 10
                || !trimmed.as_bytes()[0..4].iter().all(|b| b.is_ascii_digit())
                || trimmed.as_bytes()[4] != b'-'
                || !trimmed.as_bytes()[5..7].iter().all(|b| b.is_ascii_digit())
                || trimmed.as_bytes()[7] != b'-'
                || !trimmed.as_bytes()[8..10].iter().all(|b| b.is_ascii_digit())
            {
                return Err(HpError::InvalidArgument(format!(
                    "{field} 日期格式必须为 YYYY-MM-DD: {trimmed}"
                )));
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

fn bucket_expr(col: &str, granularity: &str) -> HpResult<String> {
    match granularity {
        "day" => Ok(format!("substr({col}, 1, 10)")),
        "week" => Ok(format!(
            "date(substr({col}, 1, 10), '-' || ((CAST(strftime('%w', substr({col}, 1, 10)) AS INTEGER) + 6) % 7) || ' days')"
        )),
        "month" => Ok(format!("substr({col}, 1, 7)")),
        other => Err(HpError::InvalidArgument(format!(
            "不支持的时间粒度: {other}（应为 day / week / month）"
        ))),
    }
}

pub(super) fn date_filter_clause(
    col: &str,
    start: &Option<String>,
    end: &Option<String>,
) -> (String, Vec<String>) {
    let mut clauses = vec![format!("{col} IS NOT NULL"), format!("length({col}) >= 10")];
    let mut bind_vals = Vec::new();
    if let Some(s) = start {
        // 对于裸列（如 started_at / created_at），直接比较可命中 B-Tree 范围索引。
        clauses.push(format!("{col} >= ?"));
        bind_vals.push(s.clone());
    }
    if let Some(e) = end {
        // ISO-8601 当天最大值在字典序上严格小于 `YYYY-MM-DD` + `~`（ASCII 126 > 'T'=84 / ' '=32 / 'Z'=90）。
        clauses.push(format!("{col} < ?"));
        bind_vals.push(format!("{e}~"));
    }
    (clauses.join(" AND "), bind_vals)
}

impl RepoDb {
    /// 记录一条音视频播放会话（用于音乐播放器 / 媒体播放器统计）。
    pub fn record_media_play_session(
        &mut self,
        file_id: &str,
        media_type: &str,
        started_at: &str,
        ended_at: &str,
        duration_seconds: i64,
        completed: bool,
    ) -> HpResult<String> {
        require_nonempty("file_id", file_id)?;
        require_nonempty("started_at", started_at)?;
        require_nonempty("ended_at", ended_at)?;
        if media_type != "audio" && media_type != "video" {
            return Err(HpError::InvalidArgument(format!(
                "media_type 必须为 audio 或 video: {media_type}"
            )));
        }
        let secs = duration_seconds.max(0);
        let id = uuid();
        self.conn()
            .execute(
                "INSERT INTO media_play_sessions (id, file_id, media_type, started_at, ended_at, duration_seconds, completed)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![id, file_id, media_type, started_at, ended_at, secs, if completed { 1 } else { 0 }],
            )
            .map_err(|e| store_err("写入播放会话统计", e))?;
        Ok(id)
    }

    /// 统计总览：仓库全局指标 + 媒体类型分布 + 今日/近7天活动。
    pub fn stats_overview(
        &self,
        today_date: &str,
        week_start_date: &str,
    ) -> HpResult<StatsOverviewData> {
        let conn = self.conn();
        let mut out = StatsOverviewData::default();

        // 单次扫描 files：总数 / 体积 / 缺失数 / 程序数 / 媒体类型分布
        let mut stmt = conn
            .prepare(
                "SELECT media_type, COUNT(*), COALESCE(SUM(size), 0),
                        COALESCE(SUM(CASE WHEN missing_status != 0 THEN 1 ELSE 0 END), 0)
                 FROM files
                 GROUP BY media_type
                 ORDER BY COUNT(*) DESC",
            )
            .map_err(|e| store_err("准备媒体类型分布查询", e))?;
        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(|e| store_err("查询媒体类型分布", e))?;
        for row in rows {
            let (media_type, count, size_bytes, missing) =
                row.map_err(|e| store_err("读取媒体类型行", e))?;
            out.total_files += count;
            out.total_size_bytes += size_bytes;
            out.missing_files += missing;
            if media_type == "program" {
                out.program_count = count;
            }
            out.media_type_breakdown.push(MediaTypeStatRow {
                media_type,
                count,
                size_bytes,
            });
        }

        out.source_count = conn
            .query_row("SELECT COUNT(*) FROM sources", [], |r| r.get(0))
            .map_err(|e| store_err("统计媒体源数", e))?;
        out.album_count = conn
            .query_row("SELECT COUNT(*) FROM albums", [], |r| r.get(0))
            .map_err(|e| store_err("统计相册数", e))?;
        out.tag_count = conn
            .query_row("SELECT COUNT(*) FROM tags", [], |r| r.get(0))
            .map_err(|e| store_err("统计标签数", e))?;
        out.tagged_file_count = conn
            .query_row("SELECT COUNT(DISTINCT file_id) FROM file_tags", [], |r| {
                r.get(0)
            })
            .map_err(|e| store_err("统计已打标文件数", e))?;
        out.rated_file_count = conn
            .query_row("SELECT COUNT(*) FROM ratings", [], |r| r.get(0))
            .map_err(|e| store_err("统计已评分文件数", e))?;
        out.marked_file_count = conn
            .query_row("SELECT COUNT(DISTINCT file_id) FROM file_marks", [], |r| {
                r.get(0)
            })
            .map_err(|e| store_err("统计已标记文件数", e))?;
        out.annotation_count = conn
            .query_row("SELECT COUNT(*) FROM reader_annotations", [], |r| r.get(0))
            .map_err(|e| store_err("统计阅读批注数", e))?;

        let week_start_sql: String = conn
            .query_row("SELECT date(?1, '-6 days')", params![today_date], |r| {
                r.get(0)
            })
            .unwrap_or_else(|_| week_start_date.to_string());

        // 单次扫描 media_play_sessions：总计 + 今日 + 近 7 天
        let (
            audio_sec,
            audio_cnt,
            video_sec,
            video_cnt,
            today_audio,
            today_video,
            week_audio,
            week_video,
        ): (i64, i64, i64, i64, i64, i64, i64, i64) = conn
            .query_row(
                "SELECT
                    COALESCE(SUM(CASE WHEN media_type = 'audio' THEN duration_seconds ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'audio' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'video' THEN duration_seconds ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'video' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'audio' AND started_at >= ?1 THEN duration_seconds ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'video' AND started_at >= ?1 THEN duration_seconds ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'audio' AND started_at >= ?2 THEN duration_seconds ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN media_type = 'video' AND started_at >= ?2 THEN duration_seconds ELSE 0 END), 0)
                 FROM media_play_sessions",
                params![today_date, week_start_sql],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )
            .map_err(|e| store_err("统计音视频播放总览", e))?;
        out.audio_play_seconds = audio_sec;
        out.audio_play_count = audio_cnt;
        out.video_play_seconds = video_sec;
        out.video_play_count = video_cnt;

        // 单次扫描 program_runs：总计 + 今日 + 近 7 天
        let (prog_cnt, prog_sec, prog_est, today_prog, week_prog): (i64, i64, i64, i64, i64) = conn
            .query_row(
                "SELECT
                    COUNT(*),
                    COALESCE(SUM(COALESCE(seconds, 0)), 0),
                    COALESCE(SUM(CASE WHEN estimated = 1 THEN COALESCE(seconds, 0) ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN started_at >= ?1 THEN COALESCE(seconds, 0) ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN started_at >= ?2 THEN COALESCE(seconds, 0) ELSE 0 END), 0)
                 FROM program_runs",
                params![today_date, week_start_sql],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .map_err(|e| store_err("统计程序运行总览", e))?;
        out.program_launch_count = prog_cnt;
        out.program_run_seconds = prog_sec;
        out.program_estimated_seconds = prog_est;

        // 单次统计今日与近 7 天导入数
        let (today_imported, week_imported): (i64, i64) = conn
            .query_row(
                "SELECT
                    COALESCE(SUM(CASE WHEN imported_at >= ?1 OR (imported_at IS NULL AND scan_time >= ?1) THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN imported_at >= ?2 OR (imported_at IS NULL AND scan_time >= ?2) THEN 1 ELSE 0 END), 0)
                 FROM files",
                params![today_date, week_start_sql],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| store_err("统计近期导入", e))?;

        out.today = RecentActivityRow {
            imported_count: today_imported,
            audio_seconds: today_audio,
            video_seconds: today_video,
            program_seconds: today_prog,
        };
        out.recent_7d = RecentActivityRow {
            imported_count: week_imported,
            audio_seconds: week_audio,
            video_seconds: week_video,
            program_seconds: week_prog,
        };
        Ok(out)
    }

    /// 时间序列统计（支持按日 / 周 / 月聚合）。
    pub fn stats_timeseries(
        &self,
        category: &str,
        granularity: &str,
        start_date: Option<&str>,
        end_date: Option<&str>,
        media_types: &[String],
    ) -> HpResult<Vec<TimeseriesPointRow>> {
        let start = validate_date_opt(start_date, "startDate")?;
        let end = validate_date_opt(end_date, "endDate")?;
        let conn = self.conn();

        match category {
            "import" => {
                let ts_col = "COALESCE(imported_at, scan_time)";
                let b_expr = bucket_expr(ts_col, granularity)?;
                let (mut where_sql, mut binds) = date_filter_clause(ts_col, &start, &end);
                if !media_types.is_empty() {
                    let placeholders = vec!["?"; media_types.len()].join(", ");
                    where_sql.push_str(&format!(" AND media_type IN ({placeholders})"));
                    for mt in media_types {
                        binds.push(mt.clone());
                    }
                }
                let sql = format!(
                    "SELECT {b_expr} AS bucket, media_type, COUNT(*), COALESCE(SUM(size), 0)
                     FROM files
                     WHERE {where_sql}
                     GROUP BY bucket, media_type
                     ORDER BY bucket ASC"
                );
                let mut stmt = conn
                    .prepare(&sql)
                    .map_err(|e| store_err("准备导入时间序列查询", e))?;
                let params_refs: Vec<&dyn rusqlite::ToSql> =
                    binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
                let rows = stmt
                    .query_map(params_refs.as_slice(), |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, i64>(3)?,
                        ))
                    })
                    .map_err(|e| store_err("查询导入时间序列", e))?;

                let mut map: BTreeMap<String, TimeseriesPointRow> = BTreeMap::new();
                for row in rows {
                    let (bucket, mtype, cnt, sz) =
                        row.map_err(|e| store_err("读取导入序列行", e))?;
                    let entry = map
                        .entry(bucket.clone())
                        .or_insert_with(|| TimeseriesPointRow {
                            bucket,
                            count: 0,
                            value: 0,
                            secondary_value: 0,
                            breakdown: Vec::new(),
                        });
                    entry.count += cnt;
                    entry.value += sz;
                    entry.breakdown.push(BucketBreakdownRow {
                        key: mtype,
                        count: cnt,
                        value: sz,
                    });
                }
                Ok(map.into_values().collect())
            }
            "audio" | "video" => {
                let b_expr = bucket_expr("started_at", granularity)?;
                let (mut where_sql, mut binds) = date_filter_clause("started_at", &start, &end);
                where_sql.push_str(" AND media_type = ?");
                binds.push(category.to_string());
                let sql = format!(
                    "SELECT {b_expr} AS bucket, COUNT(*), COALESCE(SUM(duration_seconds), 0),
                            COALESCE(SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END), 0)
                     FROM media_play_sessions
                     WHERE {where_sql}
                     GROUP BY bucket
                     ORDER BY bucket ASC"
                );
                let mut stmt = conn
                    .prepare(&sql)
                    .map_err(|e| store_err("准备播放时间序列查询", e))?;
                let params_refs: Vec<&dyn rusqlite::ToSql> =
                    binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
                let rows = stmt
                    .query_map(params_refs.as_slice(), |r| {
                        Ok(TimeseriesPointRow {
                            bucket: r.get(0)?,
                            count: r.get(1)?,
                            value: r.get(2)?,
                            secondary_value: r.get(3)?,
                            breakdown: Vec::new(),
                        })
                    })
                    .map_err(|e| store_err("查询播放时间序列", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取播放序列行", e))
            }
            "program" => {
                let b_expr = bucket_expr("started_at", granularity)?;
                let (where_sql, binds) = date_filter_clause("started_at", &start, &end);
                let sql = format!(
                    "SELECT {b_expr} AS bucket, COUNT(*), COALESCE(SUM(COALESCE(seconds, 0)), 0),
                            COALESCE(SUM(CASE WHEN estimated = 1 THEN COALESCE(seconds, 0) ELSE 0 END), 0)
                     FROM program_runs
                     WHERE {where_sql}
                     GROUP BY bucket
                     ORDER BY bucket ASC"
                );
                let mut stmt = conn
                    .prepare(&sql)
                    .map_err(|e| store_err("准备程序运行时间序列查询", e))?;
                let params_refs: Vec<&dyn rusqlite::ToSql> =
                    binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
                let rows = stmt
                    .query_map(params_refs.as_slice(), |r| {
                        Ok(TimeseriesPointRow {
                            bucket: r.get(0)?,
                            count: r.get(1)?,
                            value: r.get(2)?,
                            secondary_value: r.get(3)?,
                            breakdown: Vec::new(),
                        })
                    })
                    .map_err(|e| store_err("查询程序运行时间序列", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取程序运行序列行", e))
            }
            "annotation" => {
                let b_expr = bucket_expr("created_at", granularity)?;
                let (where_sql, binds) = date_filter_clause("created_at", &start, &end);
                let sql = format!(
                    "SELECT {b_expr} AS bucket, COUNT(*)
                     FROM reader_annotations
                     WHERE {where_sql}
                     GROUP BY bucket
                     ORDER BY bucket ASC"
                );
                let mut stmt = conn
                    .prepare(&sql)
                    .map_err(|e| store_err("准备批注时间序列查询", e))?;
                let params_refs: Vec<&dyn rusqlite::ToSql> =
                    binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
                let rows = stmt
                    .query_map(params_refs.as_slice(), |r| {
                        let cnt: i64 = r.get(1)?;
                        Ok(TimeseriesPointRow {
                            bucket: r.get(0)?,
                            count: cnt,
                            value: cnt,
                            secondary_value: 0,
                            breakdown: Vec::new(),
                        })
                    })
                    .map_err(|e| store_err("查询批注时间序列", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取批注序列行", e))
            }
            other => Err(HpError::InvalidArgument(format!(
                "不支持的统计分类: {other}"
            ))),
        }
    }

    /// 日历每日汇总数据。
    pub fn stats_calendar(
        &self,
        category: &str,
        start_date: Option<&str>,
        end_date: Option<&str>,
    ) -> HpResult<Vec<CalendarDayRow>> {
        let start = validate_date_opt(start_date, "startDate")?;
        let end = validate_date_opt(end_date, "endDate")?;
        let conn = self.conn();
        let mut days: BTreeMap<String, CalendarDayRow> = BTreeMap::new();

        let need_all = matches!(category, "all" | "" | "overview");
        let need_import = need_all || category == "import";
        let need_media = need_all || category == "audio" || category == "video";
        let need_program = need_all || category == "program";
        let need_annotation = need_all || category == "annotation" || category == "curation";

        // 1. 导入
        if need_import {
            let ts_col = "COALESCE(imported_at, scan_time)";
            let (where_sql, binds) = date_filter_clause(ts_col, &start, &end);
            let sql = format!(
                "SELECT substr({ts_col}, 1, 10) AS d, COUNT(*)
                 FROM files WHERE {where_sql} GROUP BY d"
            );
            let mut stmt = conn
                .prepare(&sql)
                .map_err(|e| store_err("准备日历导入查询", e))?;
            let params_refs: Vec<&dyn rusqlite::ToSql> =
                binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
            let rows = stmt
                .query_map(params_refs.as_slice(), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|e| store_err("查询日历导入", e))?;
            for row in rows {
                let (d, cnt) = row.map_err(|e| store_err("读取日历导入行", e))?;
                let entry = days.entry(d.clone()).or_insert_with(|| CalendarDayRow {
                    date: d,
                    ..Default::default()
                });
                entry.import_count = cnt;
            }
        }

        // 2. 音视频播放
        if need_media {
            let (where_sql, binds) = date_filter_clause("started_at", &start, &end);
            let sql = format!(
                "SELECT substr(started_at, 1, 10) AS d, media_type, COUNT(*), COALESCE(SUM(duration_seconds), 0)
                 FROM media_play_sessions WHERE {where_sql} GROUP BY d, media_type"
            );
            let mut stmt = conn
                .prepare(&sql)
                .map_err(|e| store_err("准备日历播放查询", e))?;
            let params_refs: Vec<&dyn rusqlite::ToSql> =
                binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
            let rows = stmt
                .query_map(params_refs.as_slice(), |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                    ))
                })
                .map_err(|e| store_err("查询日历播放", e))?;
            for row in rows {
                let (d, mt, cnt, secs) = row.map_err(|e| store_err("读取日历播放行", e))?;
                let entry = days.entry(d.clone()).or_insert_with(|| CalendarDayRow {
                    date: d,
                    ..Default::default()
                });
                if mt == "audio" {
                    entry.audio_count += cnt;
                    entry.audio_seconds += secs;
                } else {
                    entry.video_seconds += secs;
                }
            }
        }

        // 3. 程序运行
        if need_program {
            let (where_sql, binds) = date_filter_clause("started_at", &start, &end);
            let sql = format!(
                "SELECT substr(started_at, 1, 10) AS d, COUNT(*), COALESCE(SUM(COALESCE(seconds, 0)), 0)
                 FROM program_runs WHERE {where_sql} GROUP BY d"
            );
            let mut stmt = conn
                .prepare(&sql)
                .map_err(|e| store_err("准备日历程序查询", e))?;
            let params_refs: Vec<&dyn rusqlite::ToSql> =
                binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
            let rows = stmt
                .query_map(params_refs.as_slice(), |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })
                .map_err(|e| store_err("查询日历程序", e))?;
            for row in rows {
                let (d, cnt, secs) = row.map_err(|e| store_err("读取日历程序行", e))?;
                let entry = days.entry(d.clone()).or_insert_with(|| CalendarDayRow {
                    date: d,
                    ..Default::default()
                });
                entry.program_count = cnt;
                entry.program_seconds = secs;
            }
        }

        // 4. 阅读批注
        if need_annotation {
            let (where_sql, binds) = date_filter_clause("created_at", &start, &end);
            let sql = format!(
                "SELECT substr(created_at, 1, 10) AS d, COUNT(*)
                 FROM reader_annotations WHERE {where_sql} GROUP BY d"
            );
            let mut stmt = conn
                .prepare(&sql)
                .map_err(|e| store_err("准备日历批注查询", e))?;
            let params_refs: Vec<&dyn rusqlite::ToSql> =
                binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
            let rows = stmt
                .query_map(params_refs.as_slice(), |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|e| store_err("查询日历批注", e))?;
            for row in rows {
                let (d, cnt) = row.map_err(|e| store_err("读取日历批注行", e))?;
                let entry = days.entry(d.clone()).or_insert_with(|| CalendarDayRow {
                    date: d,
                    ..Default::default()
                });
                entry.annotation_count = cnt;
            }
        }

        // 计算当前分类的综合活跃分值
        for row in days.values_mut() {
            row.score = match category {
                "import" => row.import_count,
                "audio" => (row.audio_seconds + 59) / 60,
                "video" => (row.video_seconds + 59) / 60,
                "program" => (row.program_seconds + 59) / 60,
                "annotation" | "curation" => row.annotation_count,
                _ => {
                    row.import_count
                        + (row.audio_seconds + 59) / 60
                        + (row.video_seconds + 59) / 60
                        + (row.program_seconds + 59) / 60
                        + row.annotation_count * 2
                }
            };
        }

        Ok(days.into_values().collect())
    }

    /// 星期 × 小时时段热力图。
    pub fn stats_weekday_hour_heatmap(
        &self,
        category: &str,
        start_date: Option<&str>,
        end_date: Option<&str>,
    ) -> HpResult<Vec<WeekdayHourCellRow>> {
        let start = validate_date_opt(start_date, "startDate")?;
        let end = validate_date_opt(end_date, "endDate")?;
        let conn = self.conn();

        let (sql, binds) = match category {
            "import" => {
                let ts_col = "COALESCE(imported_at, scan_time)";
                let (mut where_sql, binds) = date_filter_clause(ts_col, &start, &end);
                where_sql.push_str(&format!(" AND length({ts_col}) >= 13"));
                let sql = format!(
                    "SELECT ((CAST(strftime('%w', substr({ts_col}, 1, 10)) AS INTEGER) + 6) % 7) AS wd,
                            CAST(substr({ts_col}, 12, 2) AS INTEGER) AS hr,
                            COUNT(*), COUNT(*)
                     FROM files WHERE {where_sql} GROUP BY wd, hr"
                );
                (sql, binds)
            }
            "audio" | "video" => {
                let (mut where_sql, mut binds) = date_filter_clause("started_at", &start, &end);
                where_sql.push_str(" AND length(started_at) >= 13 AND media_type = ?");
                binds.push(category.to_string());
                let sql = format!(
                    "SELECT ((CAST(strftime('%w', substr(started_at, 1, 10)) AS INTEGER) + 6) % 7) AS wd,
                            CAST(substr(started_at, 12, 2) AS INTEGER) AS hr,
                            COUNT(*), COALESCE(SUM(duration_seconds), 0)
                     FROM media_play_sessions WHERE {where_sql} GROUP BY wd, hr"
                );
                (sql, binds)
            }
            "program" => {
                let (mut where_sql, binds) = date_filter_clause("started_at", &start, &end);
                where_sql.push_str(" AND length(started_at) >= 13");
                let sql = format!(
                    "SELECT ((CAST(strftime('%w', substr(started_at, 1, 10)) AS INTEGER) + 6) % 7) AS wd,
                            CAST(substr(started_at, 12, 2) AS INTEGER) AS hr,
                            COUNT(*), COALESCE(SUM(COALESCE(seconds, 0)), 0)
                     FROM program_runs WHERE {where_sql} GROUP BY wd, hr"
                );
                (sql, binds)
            }
            other => {
                return Err(HpError::InvalidArgument(format!(
                    "不支持的热力图分类: {other}"
                )));
            }
        };

        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| store_err("准备时段热力图查询", e))?;
        let params_refs: Vec<&dyn rusqlite::ToSql> =
            binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
        let rows = stmt
            .query_map(params_refs.as_slice(), |r| {
                Ok(WeekdayHourCellRow {
                    weekday: r.get(0)?,
                    hour: r.get(1)?,
                    count: r.get(2)?,
                    value: r.get(3)?,
                })
            })
            .map_err(|e| store_err("查询时段热力图", e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("读取时段热力行", e))
    }

    /// 指定日期下钻明细（`YYYY-MM-DD`）。
    pub fn stats_day_detail(&self, date: &str) -> HpResult<DayDetailData> {
        let valid_date = validate_date_opt(Some(date), "date")?
            .ok_or_else(|| HpError::InvalidArgument("date 不能为空".to_string()))?;
        let conn = self.conn();
        let mut detail = DayDetailData {
            date: valid_date.clone(),
            ..Default::default()
        };

        // 1. 当日导入分类统计 + 前 200 个文件
        {
            let mut stmt = conn
                .prepare(
                    "SELECT media_type, COUNT(*), COALESCE(SUM(size), 0)
                     FROM files
                     WHERE substr(COALESCE(imported_at, scan_time), 1, 10) = ?1
                     GROUP BY media_type
                     ORDER BY COUNT(*) DESC",
                )
                .map_err(|e| store_err("准备当日导入分类查询", e))?;
            let rows = stmt
                .query_map(params![valid_date], |r| {
                    Ok(MediaTypeStatRow {
                        media_type: r.get(0)?,
                        count: r.get(1)?,
                        size_bytes: r.get(2)?,
                    })
                })
                .map_err(|e| store_err("查询当日导入分类", e))?;
            for row in rows {
                let item = row.map_err(|e| store_err("读取当日导入分类行", e))?;
                detail.imported_total += item.count;
                detail.imported_by_type.push(item);
            }

            let mut f_stmt = conn
                .prepare(
                    "SELECT id, relative_path, media_type, size, COALESCE(imported_at, scan_time)
                     FROM files
                     WHERE substr(COALESCE(imported_at, scan_time), 1, 10) = ?1
                     ORDER BY COALESCE(imported_at, scan_time) DESC
                     LIMIT 200",
                )
                .map_err(|e| store_err("准备当日导入文件查询", e))?;
            let f_rows = f_stmt
                .query_map(params![valid_date], |r| {
                    Ok(DayImportedFileRow {
                        file_id: r.get(0)?,
                        relative_path: r.get(1)?,
                        media_type: r.get(2)?,
                        size: r.get(3)?,
                        imported_at: r.get(4)?,
                    })
                })
                .map_err(|e| store_err("查询当日导入文件", e))?;
            for row in f_rows {
                detail
                    .imported_files
                    .push(row.map_err(|e| store_err("读取当日导入文件行", e))?);
            }
        }

        // 2. 当日音频 / 视频播放明细
        for (mt, target) in [
            ("audio", &mut detail.audio_sessions),
            ("video", &mut detail.video_sessions),
        ] {
            let mut stmt = conn
                .prepare(
                    "SELECT m.file_id, f.relative_path, COALESCE(SUM(m.duration_seconds), 0),
                            COUNT(*), MAX(m.ended_at)
                     FROM media_play_sessions m
                     JOIN files f ON f.id = m.file_id
                     WHERE m.media_type = ?1 AND substr(m.started_at, 1, 10) = ?2
                     GROUP BY m.file_id, f.relative_path
                     ORDER BY SUM(m.duration_seconds) DESC",
                )
                .map_err(|e| store_err("准备当日播放明细查询", e))?;
            let rows = stmt
                .query_map(params![mt, valid_date], |r| {
                    Ok(DayPlaySessionRow {
                        file_id: r.get(0)?,
                        relative_path: r.get(1)?,
                        duration_seconds: r.get(2)?,
                        play_count: r.get(3)?,
                        last_played_at: r.get(4)?,
                    })
                })
                .map_err(|e| store_err("查询当日播放明细", e))?;
            for row in rows {
                target.push(row.map_err(|e| store_err("读取当日播放明细行", e))?);
            }
        }

        // 3. 当日程序运行明细
        {
            let mut stmt = conn
                .prepare(
                    "SELECT r.id, r.file_id,
                            COALESCE(NULLIF(p.display_name, ''), f.relative_path),
                            f.relative_path, r.started_at, r.ended_at,
                            COALESCE(r.seconds, 0), r.estimated
                     FROM program_runs r
                     JOIN files f ON f.id = r.file_id
                     LEFT JOIN programs p ON p.file_id = r.file_id
                     WHERE substr(r.started_at, 1, 10) = ?1
                     ORDER BY r.started_at DESC",
                )
                .map_err(|e| store_err("准备当日程序明细查询", e))?;
            let rows = stmt
                .query_map(params![valid_date], |r| {
                    Ok(DayProgramRunRow {
                        run_id: r.get(0)?,
                        file_id: r.get(1)?,
                        display_name: r.get(2)?,
                        relative_path: r.get(3)?,
                        started_at: r.get(4)?,
                        ended_at: r.get(5)?,
                        seconds: r.get(6)?,
                        estimated: r.get::<_, i64>(7)? != 0,
                    })
                })
                .map_err(|e| store_err("查询当日程序明细", e))?;
            for row in rows {
                detail
                    .program_runs
                    .push(row.map_err(|e| store_err("读取当日程序明细行", e))?);
            }
        }

        // 4. 当日批注数
        detail.annotation_count = conn
            .query_row(
                "SELECT COUNT(*) FROM reader_annotations WHERE substr(created_at, 1, 10) = ?1",
                params![valid_date],
                |r| r.get(0),
            )
            .map_err(|e| store_err("统计当日批注数", e))?;

        Ok(detail)
    }
}
