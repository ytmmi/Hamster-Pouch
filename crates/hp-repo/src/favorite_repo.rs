//! 文件收藏仓储（database-schema.md，迁移 repo/0024）。
//!
//! 收藏是与 `ratings`、`file_marks`、`tags` 正交的独立布尔状态：
//! 音乐预览与音乐播放器共享同一张 `file_favorites` 表。

use std::collections::HashSet;

use hp_core::{HpError, HpResult};
use rusqlite::params;

use crate::repo_db::RepoDb;
use hp_db::{now_iso, require_nonempty, store_err};

/// SQLite 单语句绑定参数上限保守分块（默认 999）。
const QUERY_CHUNK_SIZE: usize = 500;

impl RepoDb {
    /// 列出当前仓库全部已收藏的文件 ID（按收藏时间倒序、ID 升序稳定排序）。
    pub fn list_favorite_file_ids(&self) -> HpResult<Vec<String>> {
        let mut stmt = self
            .conn()
            .prepare("SELECT file_id FROM file_favorites ORDER BY created_at DESC, file_id ASC")
            .map_err(|e| store_err("查询收藏列表", e))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取收藏列表", e))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析收藏列表", e))
    }

    /// 判断单个文件是否已收藏。
    pub fn is_file_favorited(&self, file_id: &str) -> HpResult<bool> {
        require_nonempty(file_id, "文件 ID")?;
        let exists: i64 = self
            .conn()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM file_favorites WHERE file_id = ?1)",
                params![file_id],
                |row| row.get(0),
            )
            .map_err(|e| store_err("查询文件收藏状态", e))?;
        Ok(exists != 0)
    }

    /// 批量查询给定文件 ID 中已收藏的子集（自动分块，避免超出 SQLite 参数上限）。
    pub fn favorite_file_ids_in(&self, file_ids: &[String]) -> HpResult<HashSet<String>> {
        let mut out = HashSet::new();
        if file_ids.is_empty() {
            return Ok(out);
        }
        for chunk in file_ids.chunks(QUERY_CHUNK_SIZE) {
            let placeholders = (1..=chunk.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(", ");
            let sql =
                format!("SELECT file_id FROM file_favorites WHERE file_id IN ({placeholders})");
            let mut stmt = self
                .conn()
                .prepare(&sql)
                .map_err(|e| store_err("批量查询收藏状态", e))?;
            let rows = stmt
                .query_map(rusqlite::params_from_iter(chunk.iter()), |row| {
                    row.get::<_, String>(0)
                })
                .map_err(|e| store_err("批量读取收藏状态", e))?;
            for row in rows {
                out.insert(row.map_err(|e| store_err("批量解析收藏状态", e))?);
            }
        }
        Ok(out)
    }

    /// 设置单个文件的收藏状态（幂等）；文件不存在时返回 `NotFound`。
    pub fn set_file_favorite(&mut self, file_id: &str, favorited: bool) -> HpResult<bool> {
        require_nonempty(file_id, "文件 ID")?;
        if favorited {
            if self.get_file(file_id)?.is_none() {
                return Err(HpError::NotFound(format!("文件不存在: {file_id}")));
            }
            self.conn()
                .execute(
                    "INSERT OR IGNORE INTO file_favorites (file_id, created_at) VALUES (?1, ?2)",
                    params![file_id, now_iso()],
                )
                .map_err(|e| store_err("添加收藏", e))?;
            Ok(true)
        } else {
            self.conn()
                .execute(
                    "DELETE FROM file_favorites WHERE file_id = ?1",
                    params![file_id],
                )
                .map_err(|e| store_err("取消收藏", e))?;
            Ok(false)
        }
    }

    /// 事务内批量设置或取消收藏，返回实际发生变更的行数。
    pub fn set_files_favorite_batch(
        &mut self,
        file_ids: &[String],
        favorited: bool,
    ) -> HpResult<usize> {
        if file_ids.is_empty() {
            return Ok(0);
        }
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启批量收藏事务", e))?;
        let now = now_iso();
        let mut changed = 0usize;
        for file_id in file_ids {
            if file_id.trim().is_empty() {
                continue;
            }
            if favorited {
                let exists: i64 = tx
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM files WHERE id = ?1)",
                        params![file_id],
                        |row| row.get(0),
                    )
                    .map_err(|e| store_err("校验收藏文件存在", e))?;
                if exists == 0 {
                    continue;
                }
                changed += tx
                    .execute(
                        "INSERT OR IGNORE INTO file_favorites (file_id, created_at) VALUES (?1, ?2)",
                        params![file_id, now],
                    )
                    .map_err(|e| store_err("批量添加收藏", e))?;
            } else {
                changed += tx
                    .execute(
                        "DELETE FROM file_favorites WHERE file_id = ?1",
                        params![file_id],
                    )
                    .map_err(|e| store_err("批量取消收藏", e))?;
            }
        }
        tx.commit().map_err(|e| store_err("提交批量收藏事务", e))?;
        Ok(changed)
    }
}
