//! 数据格式版本与**启动期格式归一**（2026-12 第 137 轮 / D256）。
//!
//! ## 「数据格式」指什么
//!
//! 索引行里那些**有版本口径**、会随版本演进换形状的列：
//!
//! - `files.mtime` 的时间文本形状（当前 = epoch 纳秒十进制整数；早期是 RFC 3339 文本）；
//! - `color_refs.color_json` 的 `version` 字段（当前 `PALETTE_FORMAT_VERSION`）；
//! - `files.subtype`（D102 起**已废弃**，恒应为 `NULL`，标记改存 `file_marks`）；
//! - `files.thumb_status` 的取值域（0 / 1 / -1）。
//!
//! 这些列的**形状变了但旧行不会被自动改写**：扫描只改它这一轮碰到的行，
//! 增量扫描更是按 `size` / `mtime` 直接跳过未变文件。于是一个升级过的库会长期
//! 混着两种形状——正是「数据格式陈旧」的具体形态。
//!
//! ## 分工
//!
//! 本模块只放**行级改写**（SQL 与它的前置查询）；判定「什么时候该归一」、
//! 「归一到哪个版本」的策略在 `hp-scanner` 的 `check::format`（`DATA_FORMAT_VERSION`）。
//! 这样 hp-repo 不认识 `PALETTE_FORMAT_VERSION` 这类媒体侧常量，
//! 依赖方向仍然是 `hp-scanner → hp-repo`。
//!
//! ## 不变量
//!
//! 归一**只动可再生的派生缓存与已废弃列**：锁定调色板、标记、评分、相册成员、
//! 阅读批注、封面一律不碰（它们是用户数据，见 D102 / D149 / D233 的同一条口径）。

use hp_core::HpResult;
use hp_db::store_err;
use rusqlite::params;

use crate::repo_db::RepoDb;

impl RepoDb {
    /// 列出全部索引行的 `(id, mtime)`（时间形状归一用）。
    ///
    /// 只取两列：全表 20 列的读法在这里是纯浪费——归一只关心这两个值，
    /// 而大库有十几万行（真实库 12 000+ 行时这一趟是毫秒级）。
    pub fn list_indexed_mtimes(&self) -> HpResult<Vec<(String, String)>> {
        let mut stmt = self
            .conn()
            .prepare("SELECT id, mtime FROM files")
            .map_err(|e| store_err("准备读取索引时间戳", e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| store_err("读取索引时间戳", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析索引时间戳", e))?;
        Ok(rows)
    }

    /// 批量改写索引行的 `mtime`（单个事务），返回实际改动的行数。
    ///
    /// 段大小按**一次事务**提交：归一发生在启动检查里，逐行自动提交会让
    /// WAL 在冷启动时多刷上千次盘。失败整批回滚——一半新一半旧的时间口径
    /// 比"没转换"更难诊断。
    pub fn update_file_mtimes(&mut self, rows: &[(String, String)]) -> HpResult<u64> {
        if rows.is_empty() {
            return Ok(0);
        }
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启时间格式归一事务", e))?;
        let mut changed = 0u64;
        {
            let mut stmt = tx
                .prepare("UPDATE files SET mtime = ?2 WHERE id = ?1")
                .map_err(|e| store_err("准备写入索引时间戳", e))?;
            for (id, mtime) in rows {
                changed += stmt
                    .execute(params![id, mtime])
                    .map_err(|e| store_err("写入索引时间戳", e))? as u64;
            }
        }
        tx.commit()
            .map_err(|e| store_err("提交时间格式归一事务", e))?;
        Ok(changed)
    }

    /// 列出全部调色板行 `(file_id, color_json)`（色板格式归一用）。
    pub fn list_color_ref_rows(&self) -> HpResult<Vec<(String, String)>> {
        let mut stmt = self
            .conn()
            .prepare("SELECT file_id, color_json FROM color_refs")
            .map_err(|e| store_err("准备读取调色板缓存", e))?;
        let rows = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| store_err("读取调色板缓存", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析调色板缓存", e))?;
        Ok(rows)
    }

    /// 批量删除调色板缓存行（单个事务），返回删除行数。
    ///
    /// 为什么删而不是改：旧版本色板是"6 色、无 `version` 字段"的产物，**颜色本身
    /// 并没有错**，错的是形状——而形状只能在重新解码图片后才知道（色数由当前参数
    /// 决定）。与其猜一个 `version` 把旧颜色盖上新的版本戳（那会让前端永远不再重算），
    /// 不如丢掉缓存，让按需路径与下次扫描重算（前端 `paletteJson.ts` 早已把
    /// "版本不符"当未提取处理）。
    pub fn delete_color_refs(&mut self, file_ids: &[String]) -> HpResult<u64> {
        if file_ids.is_empty() {
            return Ok(0);
        }
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启调色板缓存清理事务", e))?;
        let mut changed = 0u64;
        {
            let mut stmt = tx
                .prepare("DELETE FROM color_refs WHERE file_id = ?1")
                .map_err(|e| store_err("准备删除调色板缓存", e))?;
            for id in file_ids {
                changed += stmt
                    .execute(params![id])
                    .map_err(|e| store_err("删除调色板缓存", e))? as u64;
            }
        }
        tx.commit()
            .map_err(|e| store_err("提交调色板缓存清理事务", e))?;
        Ok(changed)
    }

    /// 折算**已废弃**的 `files.subtype`：`book` → `file_marks` 一行，然后把整列清成 NULL。
    ///
    /// 口径与迁移 `0010` 完全一致（D102）：只搬 `book`；`document` **不搬**——它从来
    /// 不是一种"标记状态"，只是"没打标记"的旧默认值（迁移注释里写明了这条，这里照抄，
    /// 否则升级过的库会突然给每个 txt / md 凭空多一个没人要的 `document` 标记）。
    ///
    /// 为什么迁移之后还要再来一次：迁移只跑一次，而**旧版本写过的行**不会因此变干净——
    /// 从旧备份恢复的库、或升级前就存在但此后从未被重扫过的行，仍然带着非 NULL 的
    /// `subtype`。这正是"格式陈旧"必须由启动检查收敛、而不能只靠迁移的原因。
    ///
    /// 返回 `(补回的标记行数, 清空的列数)`。幂等：没有旧值的库返回 `(0, 0)`。
    pub fn normalize_legacy_subtype(&mut self, book_mark: &str) -> HpResult<(u64, u64)> {
        let backfilled = self
            .conn()
            .execute(
                "INSERT OR IGNORE INTO file_marks (file_id, mark, added_at)
                 SELECT id, ?1, COALESCE(scan_time, '') FROM files WHERE subtype = ?1",
                params![book_mark],
            )
            .map_err(|e| store_err("折算旧 subtype 标记", e))? as u64;
        let cleared = self
            .conn()
            .execute(
                "UPDATE files SET subtype = NULL WHERE subtype IS NOT NULL",
                [],
            )
            .map_err(|e| store_err("清空废弃 subtype 列", e))? as u64;
        Ok((backfilled, cleared))
    }

    /// 把 `thumb_status` 拉回取值域（0 未生成 / 1 已生成 / -1 失败）。
    ///
    /// 越界值只可能来自旧实现或外部改写；读侧 `ThumbStatus::from_i64` 会把它降级成
    /// `NotGenerated`，于是"越界的 1 之外的值"与"0"读起来一样，但**写回时**会把
    /// 越界值原样留在库里。启动检查把他收敛成 0，让这一列真正只有一个含义。
    ///
    /// 返回被修正的行数。幂等。
    pub fn normalize_thumb_status(&mut self) -> HpResult<u64> {
        self.conn()
            .execute(
                "UPDATE files SET thumb_status = 0 WHERE thumb_status NOT IN (0, 1, -1)",
                [],
            )
            .map_err(|e| store_err("归一缩略图状态列", e))
            .map(|n| n as u64)
    }
}

#[cfg(test)]
mod tests {
    use super::RepoDb;

    /// 建一个空仓库库（`RepoDb::create` 会跑完迁移，`file_marks` 等表都在）。
    fn repo() -> (tempfile::TempDir, RepoDb) {
        let dir = tempfile::tempdir().expect("临时目录");
        let path = dir.path().join("repo.sqlite3");
        let db = RepoDb::create(&path, "格式测试").expect("建库");
        (dir, db)
    }

    /// 插一行最小的图片索引（走公开 API，不绕开列清单）。
    fn file(db: &mut RepoDb, source_id: &str, path: &str, mtime: &str) -> String {
        let id = format!("file-{path}");
        let row = hp_core::FileIndexRow {
            id: hp_core::FileId::from_raw(id.clone()),
            source_id: hp_core::SourceId::from_raw(source_id),
            relative_path: path.to_string(),
            media_type: hp_core::MediaType::Image,
            marks: Vec::new(),
            content_hash: Some("a".repeat(64)),
            content_hash_algo: Some("BLAKE3".into()),
            content_hash_algo_version: Some(1),
            perceptual_hash: Some("0123456789abcdef".into()),
            perceptual_hash_algo: Some("dHash".into()),
            perceptual_hash_algo_version: Some(1),
            size: 42,
            mtime: mtime.to_string(),
            scan_time: "2026-01-01T00:00:00Z".into(),
            verify_status: hp_core::VerifyStatus::Ok,
            thumb_status: hp_core::ThumbStatus::Generated,
            missing_status: 0,
            media_info_json: None,
            width: Some(10),
            height: Some(10),
        };
        db.upsert_file(&row).expect("写索引行");
        id
    }

    #[test]
    fn data_format_version_round_trips_and_starts_absent() {
        let (_dir, mut db) = repo();
        assert_eq!(
            db.data_format_version().expect("读版本"),
            None,
            "新库没有格式戳"
        );
        db.set_data_format_version(3).expect("写版本");
        assert_eq!(db.data_format_version().expect("读版本"), Some(3));
        // 覆盖写：同一个键只有一行。
        db.set_data_format_version(4).expect("写版本");
        assert_eq!(db.data_format_version().expect("读版本"), Some(4));
    }

    #[test]
    fn mtimes_are_read_and_rewritten_in_one_batch() {
        let (_dir, mut db) = repo();
        let source = db
            .mount_source("repo-1", "C:/photos", None, None)
            .expect("挂载源");
        let id = file(&mut db, source.id.as_str(), "a.png", "1700000000000000000");
        // 再插一行，用 upsert 明确写旧口径的时间文本。
        let row = db.get_file(&id).expect("读行").expect("行存在");
        let mut legacy = row.clone();
        legacy.id = hp_core::FileId::from_raw("legacy");
        legacy.relative_path = "b.png".into();
        legacy.mtime = "2026-01-01T00:00:00Z".into();
        db.upsert_file(&legacy).expect("写旧时间行");

        let mtimes = db.list_indexed_mtimes().expect("读全部时间戳");
        assert_eq!(mtimes.len(), 2);
        let changed = db
            .update_file_mtimes(&[("legacy".to_string(), "1767225600000000000".to_string())])
            .expect("写回时间戳");
        assert_eq!(changed, 1);
        let reread = db.get_file("legacy").expect("再读").expect("行还在");
        assert_eq!(reread.mtime, "1767225600000000000");
    }

    #[test]
    fn legacy_subtype_folds_book_into_marks_and_clears_the_column() {
        let (_dir, mut db) = repo();
        let source = db
            .mount_source("repo-1", "C:/books", None, None)
            .expect("挂载源");
        let book = file(&mut db, source.id.as_str(), "book.epub", "1");
        let doc = file(&mut db, source.id.as_str(), "notes.txt", "2");
        // 模拟"旧版本写过的行"：迁移只跑一次，从旧备份恢复的库仍可能带旧子类型。
        for (id, subtype) in [(book.as_str(), "book"), (doc.as_str(), "document")] {
            db.conn()
                .execute(
                    "UPDATE files SET subtype = ?2 WHERE id = ?1",
                    rusqlite::params![id, subtype],
                )
                .expect("写旧 subtype");
        }

        let (backfilled, cleared) = db
            .normalize_legacy_subtype(hp_core::BOOK_MARK)
            .expect("折算旧子类型");
        assert_eq!(backfilled, 1, "只有 book 折算成标记");
        assert_eq!(cleared, 2, "两种旧值都要清空（document 不折算成标记）");
        assert_eq!(
            db.list_file_marks(&book).expect("读标记"),
            vec![hp_core::FileMark::from_raw(hp_core::BOOK_MARK)],
            "book 子类型已变成 book 标记"
        );
        assert!(
            db.list_file_marks(&doc).expect("读标记").is_empty(),
            "document 不得变成标记"
        );

        // 幂等：再跑一次什么都不改。
        let (again_marks, again_cleared) = db
            .normalize_legacy_subtype(hp_core::BOOK_MARK)
            .expect("再次折算");
        assert_eq!((again_marks, again_cleared), (0, 0));
    }

    #[test]
    fn out_of_range_thumb_status_is_pulled_back_to_zero() {
        let (_dir, mut db) = repo();
        let source = db
            .mount_source("repo-1", "C:/photos", None, None)
            .expect("挂载源");
        let id = file(&mut db, source.id.as_str(), "a.png", "1");
        db.conn()
            .execute(
                "UPDATE files SET thumb_status = 7 WHERE id = ?1",
                rusqlite::params![id],
            )
            .expect("写越界状态");

        assert_eq!(db.normalize_thumb_status().expect("归一"), 1);
        let row = db.get_file(&id).expect("读行").expect("行存在");
        assert_eq!(row.thumb_status, hp_core::ThumbStatus::NotGenerated);
        assert_eq!(db.normalize_thumb_status().expect("再归一"), 0, "幂等");
    }

    #[test]
    fn color_refs_are_listed_and_deleted_in_bulk() {
        let (_dir, mut db) = repo();
        let source = db
            .mount_source("repo-1", "C:/photos", None, None)
            .expect("挂载源");
        let a = file(&mut db, source.id.as_str(), "a.png", "1");
        let b = file(&mut db, source.id.as_str(), "b.png", "2");
        db.upsert_color_ref(
            &a,
            &serde_json::json!({"version": 2, "colors": ["#ffffff"], "locked": false}).to_string(),
        )
        .expect("写色板");
        db.upsert_color_ref(
            &b,
            &serde_json::json!({"version": 2, "colors": ["#000000"], "locked": true}).to_string(),
        )
        .expect("写色板");

        let rows = db.list_color_ref_rows().expect("读色板缓存");
        assert_eq!(rows.len(), 2);
        assert_eq!(
            db.delete_color_refs(std::slice::from_ref(&a))
                .expect("删色板缓存"),
            1
        );
        assert!(
            db.get_color_ref(&a).expect("读").is_none(),
            "被选中的行已删"
        );
        assert!(
            db.get_color_ref(&b).expect("读").is_some(),
            "别的行不受影响"
        );
    }
}
