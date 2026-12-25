//! 评分仓储（database-schema.md 第 4.5 节）。

use hp_core::{FileId, HpError, HpResult, Rating, validate_rating};
use rusqlite::{OptionalExtension, Row, params};

use crate::repo_db::RepoDb;
use hp_db::{now_iso, require_nonempty, store_err};

impl RepoDb {
    /// 写入或更新文件评分（0..=5）。
    pub fn upsert_rating(&mut self, file_id: &str, rating: i64) -> HpResult<Rating> {
        require_nonempty(file_id, "文件 ID")?;
        if !validate_rating(rating) {
            return Err(HpError::InvalidArgument(format!(
                "评分超出范围(0-5): {rating}"
            )));
        }
        let updated_at = now_iso();
        self.conn()
            .execute(
                "INSERT INTO ratings (file_id, rating, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(file_id) DO UPDATE SET
                     rating = excluded.rating,
                     updated_at = excluded.updated_at",
                params![file_id, rating, updated_at],
            )
            .map_err(|e| store_err("写入评分", e))?;
        Ok(Rating {
            file_id: FileId::from_raw(file_id),
            rating,
            updated_at,
        })
    }

    /// 查询文件评分；不存在返回 `None`。
    pub fn get_rating(&self, file_id: &str) -> HpResult<Option<Rating>> {
        self.conn()
            .query_row(
                "SELECT file_id, rating, updated_at FROM ratings WHERE file_id = ?1",
                params![file_id],
                row_to_rating,
            )
            .optional()
            .map_err(|e| store_err("查询评分", e))
    }

    /// 批量查询一组文件的评分（仅返回已评分项）。
    pub fn ratings_for_files(
        &self,
        file_ids: &[String],
    ) -> HpResult<std::collections::HashMap<String, i64>> {
        use std::collections::HashMap;
        if file_ids.is_empty() {
            return Ok(HashMap::new());
        }
        let placeholders = (1..=file_ids.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!("SELECT file_id, rating FROM ratings WHERE file_id IN ({placeholders})");
        let mut stmt = self
            .conn()
            .prepare(&sql)
            .map_err(|e| store_err("批量查询评分", e))?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(file_ids.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(|e| store_err("读取批量评分", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析批量评分", e))?;
        Ok(rows.into_iter().collect())
    }

    /// 删除文件评分。
    pub fn delete_rating(&mut self, file_id: &str) -> HpResult<()> {
        self.conn()
            .execute("DELETE FROM ratings WHERE file_id = ?1", params![file_id])
            .map_err(|e| store_err("删除评分", e))?;
        Ok(())
    }
}

fn row_to_rating(row: &Row) -> rusqlite::Result<Rating> {
    Ok(Rating {
        file_id: FileId::from_raw(row.get::<_, String>(0)?),
        rating: row.get(1)?,
        updated_at: row.get(2)?,
    })
}
