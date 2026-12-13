//! 统计排行与分布查询（从 `stats_repo.rs` 拆分以控制单文件行数）及单元测试。

use hp_core::{HpError, HpResult};
use hp_db::store_err;

use crate::repo_db::RepoDb;
use crate::stats_repo::{RankingItemRow, date_filter_clause, validate_date_opt};

impl RepoDb {
    /// 排行榜与分布查询。
    pub fn stats_ranking(
        &self,
        kind: &str,
        start_date: Option<&str>,
        end_date: Option<&str>,
        limit: i64,
    ) -> HpResult<Vec<RankingItemRow>> {
        let start = validate_date_opt(start_date, "startDate")?;
        let end = validate_date_opt(end_date, "endDate")?;
        let lim = limit.clamp(1, 100);
        let conn = self.conn();

        match kind {
            "audio" | "video" => {
                let (mut where_sql, mut binds) = date_filter_clause("m.started_at", &start, &end);
                where_sql.push_str(" AND m.media_type = ?");
                binds.push(kind.to_string());
                let sql = format!(
                    "SELECT m.file_id, f.relative_path, s.alias,
                            COUNT(*), COALESCE(SUM(m.duration_seconds), 0),
                            COALESCE(SUM(CASE WHEN m.completed = 1 THEN 1 ELSE 0 END), 0),
                            MAX(m.ended_at)
                     FROM media_play_sessions m
                     JOIN files f ON f.id = m.file_id
                     LEFT JOIN sources s ON s.id = f.source_id
                     WHERE {where_sql}
                     GROUP BY m.file_id, f.relative_path, s.alias
                     ORDER BY SUM(m.duration_seconds) DESC
                     LIMIT {lim}"
                );
                let mut stmt = conn
                    .prepare(&sql)
                    .map_err(|e| store_err("准备播放排行查询", e))?;
                let params_refs: Vec<&dyn rusqlite::ToSql> =
                    binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
                let rows = stmt
                    .query_map(params_refs.as_slice(), |r| {
                        Ok(RankingItemRow {
                            id: r.get(0)?,
                            label: r.get(1)?,
                            sub_label: r.get(2)?,
                            count: r.get(3)?,
                            value: r.get(4)?,
                            secondary_value: r.get(5)?,
                            last_at: r.get(6)?,
                        })
                    })
                    .map_err(|e| store_err("查询播放排行", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取播放排行行", e))
            }
            "program" => {
                let (where_sql, binds) = date_filter_clause("r.started_at", &start, &end);
                let sql = format!(
                    "SELECT r.file_id,
                            COALESCE(NULLIF(p.display_name, ''), f.relative_path),
                            f.relative_path,
                            COUNT(*),
                            COALESCE(SUM(COALESCE(r.seconds, 0)), 0),
                            COALESCE(SUM(CASE WHEN r.estimated = 1 THEN COALESCE(r.seconds, 0) ELSE 0 END), 0),
                            MAX(r.started_at)
                     FROM program_runs r
                     JOIN files f ON f.id = r.file_id
                     LEFT JOIN programs p ON p.file_id = r.file_id
                     WHERE {where_sql}
                     GROUP BY r.file_id, p.display_name, f.relative_path
                     ORDER BY SUM(COALESCE(r.seconds, 0)) DESC
                     LIMIT {lim}"
                );
                let mut stmt = conn
                    .prepare(&sql)
                    .map_err(|e| store_err("准备程序排行查询", e))?;
                let params_refs: Vec<&dyn rusqlite::ToSql> =
                    binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
                let rows = stmt
                    .query_map(params_refs.as_slice(), |r| {
                        Ok(RankingItemRow {
                            id: r.get(0)?,
                            label: r.get(1)?,
                            sub_label: r.get(2)?,
                            count: r.get(3)?,
                            value: r.get(4)?,
                            secondary_value: r.get(5)?,
                            last_at: r.get(6)?,
                        })
                    })
                    .map_err(|e| store_err("查询程序排行", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取程序排行行", e))
            }
            "mediaType" => {
                let (where_sql, binds) =
                    date_filter_clause("COALESCE(imported_at, scan_time)", &start, &end);
                let sql = format!(
                    "SELECT media_type, COUNT(*), COALESCE(SUM(size), 0)
                     FROM files WHERE {where_sql}
                     GROUP BY media_type ORDER BY COUNT(*) DESC LIMIT {lim}"
                );
                let mut stmt = conn
                    .prepare(&sql)
                    .map_err(|e| store_err("准备媒体类型排行查询", e))?;
                let params_refs: Vec<&dyn rusqlite::ToSql> =
                    binds.iter().map(|s| s as &dyn rusqlite::ToSql).collect();
                let rows = stmt
                    .query_map(params_refs.as_slice(), |r| {
                        let mt: String = r.get(0)?;
                        let cnt: i64 = r.get(1)?;
                        let sz: i64 = r.get(2)?;
                        Ok(RankingItemRow {
                            id: mt.clone(),
                            label: mt,
                            sub_label: None,
                            count: cnt,
                            value: sz,
                            secondary_value: 0,
                            last_at: None,
                        })
                    })
                    .map_err(|e| store_err("查询媒体类型排行", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取媒体类型排行行", e))
            }
            "source" => {
                let mut stmt = conn
                    .prepare(&format!(
                        "SELECT s.id, COALESCE(NULLIF(s.alias, ''), s.local_path), s.local_path,
                                COUNT(f.id), COALESCE(SUM(f.size), 0)
                         FROM sources s
                         LEFT JOIN files f ON f.source_id = s.id
                         GROUP BY s.id
                         ORDER BY COUNT(f.id) DESC
                         LIMIT {lim}"
                    ))
                    .map_err(|e| store_err("准备媒体源排行查询", e))?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok(RankingItemRow {
                            id: r.get(0)?,
                            label: r.get(1)?,
                            sub_label: r.get(2)?,
                            count: r.get(3)?,
                            value: r.get(4)?,
                            secondary_value: 0,
                            last_at: None,
                        })
                    })
                    .map_err(|e| store_err("查询媒体源排行", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取媒体源排行行", e))
            }
            "tag" => {
                let mut stmt = conn
                    .prepare(&format!(
                        "SELECT t.id, t.name, t.color, COUNT(ft.file_id)
                         FROM tags t
                         JOIN file_tags ft ON ft.tag_id = t.id
                         GROUP BY t.id, t.name, t.color
                         ORDER BY COUNT(ft.file_id) DESC
                         LIMIT {lim}"
                    ))
                    .map_err(|e| store_err("准备标签排行查询", e))?;
                let rows = stmt
                    .query_map([], |r| {
                        let cnt: i64 = r.get(3)?;
                        Ok(RankingItemRow {
                            id: r.get(0)?,
                            label: r.get(1)?,
                            sub_label: r.get(2)?,
                            count: cnt,
                            value: cnt,
                            secondary_value: 0,
                            last_at: None,
                        })
                    })
                    .map_err(|e| store_err("查询标签排行", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取标签排行行", e))
            }
            "rating" => {
                let mut stmt = conn
                    .prepare(
                        "SELECT rating, COUNT(*) FROM ratings GROUP BY rating ORDER BY rating DESC",
                    )
                    .map_err(|e| store_err("准备评分分布查询", e))?;
                let rows = stmt
                    .query_map([], |r| {
                        let rating: i64 = r.get(0)?;
                        let cnt: i64 = r.get(1)?;
                        Ok(RankingItemRow {
                            id: rating.to_string(),
                            label: rating.to_string(),
                            sub_label: None,
                            count: cnt,
                            value: cnt,
                            secondary_value: 0,
                            last_at: None,
                        })
                    })
                    .map_err(|e| store_err("查询评分分布", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取评分分布行", e))
            }
            "mark" => {
                let mut stmt = conn
                    .prepare(&format!(
                        "SELECT mark, COUNT(*) FROM file_marks GROUP BY mark ORDER BY COUNT(*) DESC LIMIT {lim}"
                    ))
                    .map_err(|e| store_err("准备标记分布查询", e))?;
                let rows = stmt
                    .query_map([], |r| {
                        let mark: String = r.get(0)?;
                        let cnt: i64 = r.get(1)?;
                        Ok(RankingItemRow {
                            id: mark.clone(),
                            label: mark,
                            sub_label: None,
                            count: cnt,
                            value: cnt,
                            secondary_value: 0,
                            last_at: None,
                        })
                    })
                    .map_err(|e| store_err("查询标记分布", e))?;
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|e| store_err("读取标记分布行", e))
            }
            other => Err(HpError::InvalidArgument(format!(
                "不支持的排行类型: {other}"
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use hp_core::{FileId, FileIndexRow, MediaType, SourceId, ThumbStatus, VerifyStatus};

    #[test]
    fn stats_migration_playback_and_import_preserve_work() {
        let dir = tempfile::tempdir().expect("tempdir");
        let mut db = RepoDb::create(dir.path().join("repo.db"), "test").expect("create repo");
        db.conn()
            .execute(
                "INSERT INTO sources (id, repo_id, local_path, alias, parent_source_id, mounted, mounted_at)
                 VALUES ('s1', 'r1', 'E:/music', 'Music', NULL, 1, '2026-12-01T10:00:00Z')",
                [],
            )
            .expect("insert source");

        let mut f = FileIndexRow {
            id: FileId::from_raw("f1"),
            source_id: SourceId::from_raw("s1"),
            relative_path: "song.mp3".to_string(),
            media_type: MediaType::Audio,
            content_hash: None,
            content_hash_algo: None,
            content_hash_algo_version: None,
            perceptual_hash: None,
            perceptual_hash_algo: None,
            perceptual_hash_algo_version: None,
            size: 1024,
            mtime: "2026-12-01T10:00:00Z".to_string(),
            scan_time: "2026-12-01T10:00:00Z".to_string(),
            verify_status: VerifyStatus::Ok,
            thumb_status: ThumbStatus::NotGenerated,
            missing_status: 0,
            marks: Vec::new(),
            media_info_json: None,
            width: None,
            height: None,
        };
        db.upsert_file(&f).expect("insert file");
        // 重扫更新 scan_time，imported_at 应保持首次导入时间
        f.scan_time = "2026-12-10T10:00:00Z".to_string();
        db.upsert_file(&f).expect("rescan file");

        db.record_media_play_session(
            "f1",
            "audio",
            "2026-12-13T09:15:00+08:00",
            "2026-12-13T09:20:00+08:00",
            300,
            true,
        )
        .expect("record audio play");

        let overview = db
            .stats_overview("2026-12-13", "2026-12-07")
            .expect("overview");
        assert_eq!(overview.total_files, 1);
        assert_eq!(overview.audio_play_seconds, 300);
        assert_eq!(overview.audio_play_count, 1);

        let ts = db
            .stats_timeseries("import", "day", Some("2026-12-01"), Some("2026-12-13"), &[])
            .expect("timeseries");
        assert_eq!(ts.len(), 1);
        assert_eq!(ts[0].bucket, "2026-12-01");

        let detail = db.stats_day_detail("2026-12-13").expect("day detail");
        assert_eq!(detail.audio_sessions.len(), 1);
        assert_eq!(detail.audio_sessions[0].duration_seconds, 300);

        let cal = db
            .stats_calendar("all", Some("2026-12-01"), Some("2026-12-13"))
            .expect("calendar");
        assert_eq!(cal.len(), 2);
    }
}
