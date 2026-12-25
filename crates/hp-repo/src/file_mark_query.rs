//! 按标记直接关联查询文件列表（从 `file_repo.rs` 拆分以控制单文件体积）。

use hp_core::{FileIndexRow, HpResult};
use hp_db::{require_nonempty, store_err};
use rusqlite::params;

use crate::file_repo::{FILE_COLUMNS_F, load_marks_for, row_to_file};
use crate::repo_db::RepoDb;
use crate::source_exclusion_repo::EXCLUDED_PATH_PREDICATE;

impl RepoDb {
    /// 按标记过滤查询文件列表（SQL `JOIN file_marks`，避免全库扫描后在内存过滤）。
    pub fn query_files_with_mark(
        &self,
        repo_id: &str,
        mark: &str,
        source_id: Option<&str>,
        dir_prefix: Option<&str>,
    ) -> HpResult<Vec<FileIndexRow>> {
        require_nonempty(repo_id, "仓库 ID")?;
        require_nonempty(mark, "标记")?;
        let dir_bounds = dir_prefix.filter(|p| !p.trim().is_empty()).map(|p| {
            let clean = p.trim_matches('/').replace('\\', "/");
            (format!("{clean}/"), format!("{clean}0"))
        });
        let (dir_lower, dir_upper) = match dir_bounds {
            Some((lo, hi)) => (Some(lo), Some(hi)),
            None => (None, None),
        };
        let sql = format!(
            "SELECT {FILE_COLUMNS_F}
             FROM file_marks fm
             JOIN files f ON f.id = fm.file_id
             JOIN sources s ON s.id = f.source_id
             WHERE s.repo_id = ?1
               AND s.mounted = 1
               AND f.missing_status = 0
               AND fm.mark = ?2
               AND (?3 IS NULL OR f.source_id = ?3)
               AND (?4 IS NULL OR (f.relative_path >= ?4 AND f.relative_path < ?5))
               AND {excluded}
             ORDER BY f.relative_path, f.source_id, f.id",
            excluded = EXCLUDED_PATH_PREDICATE
        );
        let mut stmt = self
            .conn()
            .prepare(&sql)
            .map_err(|e| store_err("按标记查询文件列表", e))?;
        let mut rows = stmt
            .query_map(
                params![repo_id, mark, source_id, dir_lower, dir_upper],
                row_to_file,
            )
            .map_err(|e| store_err("读取标记文件列表", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析标记文件列表", e))?;
        load_marks_for(self.conn(), &mut rows)?;
        Ok(rows)
    }
}
