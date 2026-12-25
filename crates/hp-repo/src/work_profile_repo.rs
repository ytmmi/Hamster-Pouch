//! 作品档案（漫画 / 图书）、阅读会话与自动标记取消记忆仓储（迁移 0023）。

use hp_core::HpResult;
use hp_db::{now_iso, require_nonempty, store_err, uuid};
use rusqlite::{OptionalExtension, params};

use crate::repo_db::RepoDb;

/// `work_profiles` 表行。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkProfileRow {
    pub file_id: String,
    pub display_title: Option<String>,
    pub description: Option<String>,
    pub updated_at: String,
}

/// `reading_sessions` 表行。
#[derive(Debug, Clone, PartialEq)]
pub struct ReadingSessionRow {
    pub id: String,
    pub file_id: String,
    /// `"manga"` | `"book"`
    pub kind: String,
    pub chapter_key: Option<String>,
    pub page_index: i64,
    pub page_count: Option<i64>,
    pub progress: f64,
    pub duration_sec: i64,
    pub started_at: String,
    pub ended_at: String,
}

/// 新建阅读会话入参。
#[derive(Debug, Clone, PartialEq)]
pub struct NewReadingSession {
    pub file_id: String,
    pub kind: String,
    pub chapter_key: Option<String>,
    pub page_index: i64,
    pub page_count: Option<i64>,
    pub progress: f64,
    pub duration_sec: i64,
    pub started_at: Option<String>,
    pub ended_at: Option<String>,
}

/// 作品阅读统计摘要。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ReadingStatsSummary {
    pub read_count: u64,
    pub total_duration_sec: u64,
    pub last_read_at: Option<String>,
    pub last_chapter_key: Option<String>,
    pub last_page_index: i64,
    pub last_page_count: Option<i64>,
    pub last_progress: f64,
}

impl RepoDb {
    /// 读取作品档案（若未编辑过则返回 `None`）。
    pub fn get_work_profile(&self, file_id: &str) -> HpResult<Option<WorkProfileRow>> {
        require_nonempty(file_id, "文件 ID")?;
        self.conn()
            .query_row(
                "SELECT file_id, display_title, description, updated_at
                 FROM work_profiles WHERE file_id = ?1",
                params![file_id],
                |row| {
                    Ok(WorkProfileRow {
                        file_id: row.get(0)?,
                        display_title: row.get(1)?,
                        description: row.get(2)?,
                        updated_at: row.get(3)?,
                    })
                },
            )
            .optional()
            .map_err(|e| store_err("读取作品档案", e))
    }

    /// 写入或更新作品档案。传 `None` 表示不改动该字段；传空字符串则清空为 `NULL`。
    pub fn upsert_work_profile(
        &mut self,
        file_id: &str,
        display_title: Option<&str>,
        description: Option<&str>,
    ) -> HpResult<WorkProfileRow> {
        require_nonempty(file_id, "文件 ID")?;
        let existing = self.get_work_profile(file_id)?;
        let next_title = match display_title {
            Some(s) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            }
            None => existing.as_ref().and_then(|r| r.display_title.clone()),
        };
        let next_desc = match description {
            Some(s) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            }
            None => existing.as_ref().and_then(|r| r.description.clone()),
        };
        let updated_at = now_iso();
        self.conn()
            .execute(
                "INSERT INTO work_profiles (file_id, display_title, description, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(file_id) DO UPDATE SET
                     display_title = excluded.display_title,
                     description = excluded.description,
                     updated_at = excluded.updated_at",
                params![file_id, next_title, next_desc, updated_at],
            )
            .map_err(|e| store_err("写入作品档案", e))?;
        Ok(WorkProfileRow {
            file_id: file_id.to_string(),
            display_title: next_title,
            description: next_desc,
            updated_at,
        })
    }

    /// 记录一次阅读会话（或阅读进度快照）。
    pub fn record_reading_session(
        &mut self,
        input: &NewReadingSession,
    ) -> HpResult<ReadingSessionRow> {
        require_nonempty(&input.file_id, "文件 ID")?;
        require_nonempty(&input.kind, "阅读类型")?;
        let id = uuid();
        let now = now_iso();
        let started_at = input.started_at.clone().unwrap_or_else(|| now.clone());
        let ended_at = input.ended_at.clone().unwrap_or(now);
        let progress = input.progress.clamp(0.0, 1.0);
        let duration_sec = input.duration_sec.max(0);
        let page_index = input.page_index.max(0);
        self.conn()
            .execute(
                "INSERT INTO reading_sessions (
                     id, file_id, kind, chapter_key, page_index, page_count,
                     progress, duration_sec, started_at, ended_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                params![
                    id,
                    input.file_id,
                    input.kind,
                    input.chapter_key,
                    page_index,
                    input.page_count,
                    progress,
                    duration_sec,
                    started_at,
                    ended_at,
                ],
            )
            .map_err(|e| store_err("记录阅读会话", e))?;
        Ok(ReadingSessionRow {
            id,
            file_id: input.file_id.clone(),
            kind: input.kind.clone(),
            chapter_key: input.chapter_key.clone(),
            page_index,
            page_count: input.page_count,
            progress,
            duration_sec,
            started_at,
            ended_at,
        })
    }

    /// 查询某作品的最近 N 条阅读会话（按结束时间倒序）。
    pub fn list_reading_sessions(
        &self,
        file_id: &str,
        limit: i64,
    ) -> HpResult<Vec<ReadingSessionRow>> {
        require_nonempty(file_id, "文件 ID")?;
        let limit = limit.clamp(1, 200);
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT id, file_id, kind, chapter_key, page_index, page_count,
                        progress, duration_sec, started_at, ended_at
                 FROM reading_sessions
                 WHERE file_id = ?1
                 ORDER BY ended_at DESC, rowid DESC
                 LIMIT ?2",
            )
            .map_err(|e| store_err("查询阅读会话", e))?;
        let rows = stmt
            .query_map(params![file_id, limit], |row| {
                Ok(ReadingSessionRow {
                    id: row.get(0)?,
                    file_id: row.get(1)?,
                    kind: row.get(2)?,
                    chapter_key: row.get(3)?,
                    page_index: row.get(4)?,
                    page_count: row.get(5)?,
                    progress: row.get(6)?,
                    duration_sec: row.get(7)?,
                    started_at: row.get(8)?,
                    ended_at: row.get(9)?,
                })
            })
            .map_err(|e| store_err("读取阅读会话", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析阅读会话", e))?;
        Ok(rows)
    }

    /// 读取某作品最新一次阅读位置。
    pub fn get_latest_reading_position(
        &self,
        file_id: &str,
    ) -> HpResult<Option<ReadingSessionRow>> {
        Ok(self.list_reading_sessions(file_id, 1)?.into_iter().next())
    }

    /// 汇总某作品的阅读次数、总时长与最新进度。
    pub fn get_reading_stats(&self, file_id: &str) -> HpResult<ReadingStatsSummary> {
        require_nonempty(file_id, "文件 ID")?;
        let (read_count, total_duration_sec): (i64, i64) = self
            .conn()
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(duration_sec), 0)
                 FROM reading_sessions WHERE file_id = ?1",
                params![file_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|e| store_err("统计阅读次数", e))?;
        let latest = self.get_latest_reading_position(file_id)?;
        Ok(ReadingStatsSummary {
            read_count: read_count.max(0) as u64,
            total_duration_sec: total_duration_sec.max(0) as u64,
            last_read_at: latest.as_ref().map(|r| r.ended_at.clone()),
            last_chapter_key: latest.as_ref().and_then(|r| r.chapter_key.clone()),
            last_page_index: latest.as_ref().map(|r| r.page_index).unwrap_or(0),
            last_page_count: latest.as_ref().and_then(|r| r.page_count),
            last_progress: latest.as_ref().map(|r| r.progress).unwrap_or(0.0),
        })
    }

    /// 批量汇总一组作品的阅读次数、总时长与最新进度（分块查询避免 `too many SQL variables`）。
    pub fn get_reading_stats_batch(
        &self,
        file_ids: &[String],
    ) -> HpResult<std::collections::HashMap<String, ReadingStatsSummary>> {
        use std::collections::HashMap;
        const CHUNK_SIZE: usize = 400;
        let mut out: HashMap<String, ReadingStatsSummary> = HashMap::new();
        if file_ids.is_empty() {
            return Ok(out);
        }
        for chunk in file_ids.chunks(CHUNK_SIZE) {
            let placeholders = (1..=chunk.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(", ");

            let agg_sql = format!(
                "SELECT file_id, COUNT(*), COALESCE(SUM(duration_sec), 0)
                 FROM reading_sessions
                 WHERE file_id IN ({placeholders})
                 GROUP BY file_id"
            );
            let mut stmt = self
                .conn()
                .prepare(&agg_sql)
                .map_err(|e| store_err("批量统计阅读次数", e))?;
            let agg_rows = stmt
                .query_map(rusqlite::params_from_iter(chunk.iter()), |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                    ))
                })
                .map_err(|e| store_err("读取批量阅读统计", e))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| store_err("解析批量阅读统计", e))?;
            for (fid, cnt, dur) in agg_rows {
                out.insert(
                    fid,
                    ReadingStatsSummary {
                        read_count: cnt.max(0) as u64,
                        total_duration_sec: dur.max(0) as u64,
                        ..ReadingStatsSummary::default()
                    },
                );
            }

            let latest_sql = format!(
                "SELECT rs.file_id, rs.chapter_key, rs.page_index, rs.page_count, rs.progress, rs.ended_at
                 FROM reading_sessions rs
                 INNER JOIN (
                     SELECT file_id, MAX(rowid) AS max_rowid
                     FROM reading_sessions
                     WHERE file_id IN ({placeholders})
                     GROUP BY file_id
                 ) latest ON rs.file_id = latest.file_id AND rs.rowid = latest.max_rowid"
            );
            let mut stmt2 = self
                .conn()
                .prepare(&latest_sql)
                .map_err(|e| store_err("批量查询最新阅读位置", e))?;
            let latest_rows = stmt2
                .query_map(rusqlite::params_from_iter(chunk.iter()), |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, Option<String>>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, Option<i64>>(3)?,
                        row.get::<_, f64>(4)?,
                        row.get::<_, String>(5)?,
                    ))
                })
                .map_err(|e| store_err("读取批量最新阅读位置", e))?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| store_err("解析批量最新阅读位置", e))?;
            for (fid, chapter_key, page_index, page_count, progress, ended_at) in latest_rows {
                let entry = out.entry(fid).or_default();
                entry.last_chapter_key = chapter_key;
                entry.last_page_index = page_index;
                entry.last_page_count = page_count;
                entry.last_progress = progress;
                entry.last_read_at = Some(ended_at);
            }
        }
        Ok(out)
    }

    /// 判断某文件的某个自动标记是否已被用户手动取消。
    pub fn is_mark_dismissed(&self, file_id: &str, mark: &str) -> HpResult<bool> {
        require_nonempty(file_id, "文件 ID")?;
        require_nonempty(mark, "标记")?;
        let found: Option<i64> = self
            .conn()
            .query_row(
                "SELECT 1 FROM file_mark_dismissed WHERE file_id = ?1 AND mark = ?2",
                params![file_id, mark],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_err("查询取消标记记录", e))?;
        Ok(found.is_some())
    }

    /// 登记用户手动取消的自动标记（重扫时不再自动补回）。
    pub fn dismiss_file_mark(&mut self, file_id: &str, mark: &str) -> HpResult<()> {
        require_nonempty(file_id, "文件 ID")?;
        require_nonempty(mark, "标记")?;
        self.conn()
            .execute(
                "INSERT OR REPLACE INTO file_mark_dismissed (file_id, mark, dismissed_at)
                 VALUES (?1, ?2, ?3)",
                params![file_id, mark, now_iso()],
            )
            .map_err(|e| store_err("记录取消标记", e))?;
        Ok(())
    }

    /// 清除取消标记记录（用户重新手动打标时调用）。
    pub fn undismiss_file_mark(&mut self, file_id: &str, mark: &str) -> HpResult<()> {
        require_nonempty(file_id, "文件 ID")?;
        require_nonempty(mark, "标记")?;
        self.conn()
            .execute(
                "DELETE FROM file_mark_dismissed WHERE file_id = ?1 AND mark = ?2",
                params![file_id, mark],
            )
            .map_err(|e| store_err("清除取消标记记录", e))?;
        Ok(())
    }
}
