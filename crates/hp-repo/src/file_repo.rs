//! 文件索引仓储（RFC 0001 / database-schema.md 第 4.3 节）。

use hp_core::{
    FileId, FileIndexRow, FileMark, HpError, HpResult, MediaType, SourceId, ThumbStatus,
    VerifyStatus,
};
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::repo_db::RepoDb;
use crate::source_exclusion_repo::EXCLUDED_PATH_PREDICATE;
use hp_db::{now_iso, require_nonempty, store_err};

/// 单页最大条数（防调用方一次拉全库；契约里 `limit` 只是页大小）。
pub const FILE_QUERY_MAX_LIMIT: i64 = 1000;

/// 扫描准备阶段的**一次性快照行**：只取"要不要重算"所需的列（`docs/issues/0018` 第 43 轮）。
///
/// 为什么不复用 [`FileIndexRow`]：准备阶段只要 6 个字段，却要对**每个文件**做一次判定。
/// 旧实现走 [`RepoDb::get_file_by_path`]（1 条 SELECT + 1 条 marks 查询），再对每张图额外
/// `get_color_ref` 一次——5 万文件就是 10 万条串行 SQL。这里一条 `files LEFT JOIN color_refs`
/// 取回全部，SQL 条数与文件数脱钩（标记仍单独装载，那是对多表）。
#[derive(Debug, Clone)]
pub struct ScanPrepareRow {
    pub id: String,
    pub relative_path: String,
    pub size: i64,
    pub mtime: String,
    /// 已存内容哈希；`None` 表示这份内容**从没算过**（音频占位行就地升级的判据，D115）。
    pub content_hash: Option<String>,
    /// 已有标记（按 `mark` 升序）。扫描只在集合为空时补默认值，**不覆盖**用户的选择（D102）。
    pub marks: Vec<FileMark>,
    /// `color_refs.color_json`；`None` = 还没有调色板行。`locked: true` 时重扫不得覆盖（D82）。
    pub color_json: Option<String>,
    /// `files.missing_status`（0 = 正常，非 0 = 上一轮已判定缺失，D233）。
    ///
    /// 扫描据此把"旧索引"分两步清掉：首次发现磁盘上没有 → 只置缺失位（保留标签 / 相册成员，
    /// RFC 0001 的"不立即删除"）；**下一次**扫描确认它仍然不在 → 真删行。
    pub missing_status: i64,
    /// 该行是否已被收敛成「仅索引」（`files.index_only`，迁移 0016）。
    ///
    /// 扫描据此判断**排除状态有没有变**：`true` 表示衍生产物已被有意清除，若这行现已回到
    /// 可见范围（用户取消了排除），就必须**强制重算**而不是按 size/mtime 判"未变化"跳过——
    /// 跳过会让它的哈希与缩略图永远回不来。
    pub index_only: bool,
    /// `files.thumb_status`（0 未生成 / 1 已生成 / -1 失败）。
    ///
    /// 与下一列一起构成「派生数据是否齐全」的判据（2026-11-23 扫描速度专项 P0-2）：
    /// 全量重扫会忽略 size/mtime 重新核对，但**内容哈希一致时派生数据本来就是同一份**，
    /// 只要缩略图与感知哈希都在，就没有理由再整图解码一次（实测 12 267 张 AVIF 的
    /// `--full` 是 1572 s，其中解码占绝大部分）。
    pub thumb_status: ThumbStatus,
    /// `files.perceptual_hash`（16 位十六进制 dHash）；`None` = 从来没算成功过。
    pub perceptual_hash: Option<String>,
    /// `files.perceptual_hash_algo_version`；复用时用它挡「旧版本算的 dHash 被盖上版本戳」。
    ///
    /// 缺了它，`PERCEPTUAL_HASH_ALGO_VERSION` 一升级，全量重扫就会把旧算法的值与新版本号
    /// 一起写回库——库里从此声称这些 dHash 是新算法的产物，而去重 / 相似检索会静默错配。
    pub perceptual_hash_algo_version: Option<i64>,
}

/// 缺失检测用的最小行，不带标记、不带其余列。
///
/// `missing_status` 是"上一轮就判过缺失"的证据：扫描据此把清理分成两步——首次发现磁盘上没有
/// 只置位（保留标签 / 相册成员，RFC 0001「不立即删除索引」），**再下一次**仍没有才真删行（D233）。
/// `content_hash` 只用于删行后判断"这份内容还有没有别处可见"，从而决定要不要清缩略图缓存。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceFileLocation {
    pub id: String,
    pub relative_path: String,
    /// 0 = 正常；非 0 = 上一轮扫描已判定缺失。
    pub missing_status: i64,
    /// 已存内容哈希；`None` = 占位行或从未算过。
    pub content_hash: Option<String>,
}

/// `file.query` 的过滤条件。
///
/// `media_types` 是**集合**而不是单个取值（2026-10-08 用户口径：「媒体预览不包含 text 类型，
/// text 类型在图书预览显示」）：面板的类型域本来就是"一组"——媒体预览的「全部」指的是
/// **图片 / 视频 / 音频这三个**（不是"索引里的一切"），图书预览指的是**文本 + PDF**。
/// 用单值表达不出前者，"全部"就只能落到"不筛"上，于是文本类会漏进媒体预览。
/// **空切片 = 不筛**（没有限定，返回全部）。
#[derive(Debug, Clone, Default)]
pub struct FileQueryFilter<'a> {
    pub media_types: &'a [MediaType],
    pub source_id: Option<&'a str>,
    /// 只返回 `relative_path` 以 `<dir_prefix>/` 开头的文件（含更深子目录）。
    pub dir_prefix: Option<&'a str>,
}

/// 键集游标：指向排序键 `(relative_path, source_id, id)` 上**最后一个已返回行**。
///
/// 对外是**不透明字符串**（[`FileQueryCursor::encode`] / [`FileQueryCursor::decode`]）：
/// 契约只承诺"把它原样回传即可续页"，不承诺编码格式。
///
/// 编码是 `"{路径字节长度}\u{1f}{路径}\u{1f}{source_id}\u{1f}{id}"`：
/// **先读长度再按字节切**，因此相对路径里即使出现分隔符也不歧义
/// （用 `split` 拼串在某些文件名上会切错）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FileQueryCursor {
    pub relative_path: String,
    pub source_id: String,
    pub id: String,
}

/// 游标字段分隔符（U+001F，单元分隔符）。
const CURSOR_SEP: char = '\u{1f}';

impl FileQueryCursor {
    fn is_empty(&self) -> bool {
        self.relative_path.is_empty() && self.source_id.is_empty() && self.id.is_empty()
    }

    /// 编码为可回传的游标字符串。
    pub fn encode(&self) -> String {
        format!(
            "{}{CURSOR_SEP}{}{CURSOR_SEP}{}{CURSOR_SEP}{}",
            self.relative_path.len(),
            self.relative_path,
            self.source_id,
            self.id
        )
    }

    /// 解析调用方回传的游标（非法即 `validation`，**不静默从头开始**）。
    pub fn decode(raw: &str) -> HpResult<Self> {
        let invalid = || {
            HpError::InvalidArgument("游标格式非法（应由上次响应的 nextCursor 原样回传）".into())
        };
        let Some(sep1) = raw.find(CURSOR_SEP) else {
            return Err(invalid());
        };
        let len: usize = raw[..sep1].parse().map_err(|_| invalid())?;
        let rest = &raw[sep1 + CURSOR_SEP.len_utf8()..];
        if rest.len() < len || !rest.is_char_boundary(len) {
            return Err(invalid());
        }
        let (path, rest) = rest.split_at(len);
        let Some(rest) = rest.strip_prefix(CURSOR_SEP) else {
            return Err(invalid());
        };
        let Some((source_id, id)) = rest.split_once(CURSOR_SEP) else {
            return Err(invalid());
        };
        Ok(Self {
            relative_path: path.to_string(),
            source_id: source_id.to_string(),
            id: id.to_string(),
        })
    }
}

/// `files` 表列清单（与迁移 0001 + 0002 + 0008 顺序一致）。
///
/// **`subtype` 列已废弃（D102）**：标记改存 `file_marks` 一对多表，本列新代码**不读不写**。
/// 它仍留在 SELECT 里是为了让[列下标稳定]（`FILE_COLUMN_COUNT` 被相册分页用于算追加列
/// 下标），删除它会让拼接的 `?N` 编号与 JOIN 偏移整体挪位——而 `0001` 是 forward-only、
/// 不能改。读取时该列被**忽略**（`row_to_file` 不把它写进 `FileIndexRow`）。
const FILE_COLUMNS: &str = "id, source_id, relative_path, media_type, subtype, \
     content_hash, content_hash_algo, content_hash_algo_version, \
     perceptual_hash, perceptual_hash_algo, perceptual_hash_algo_version, \
     size, mtime, scan_time, verify_status, thumb_status, missing_status, media_info_json, \
     width, height";

/// 带 `f.` 前缀的列清单（JOIN 查询用）。
///
/// `pub(crate)`：同 crate 的相册分页查询复用同一套列，保证"文件行长什么样"只有一处定义。
pub(crate) const FILE_COLUMNS_F: &str = "f.id, f.source_id, f.relative_path, f.media_type, f.subtype, \
     f.content_hash, f.content_hash_algo, f.content_hash_algo_version, \
     f.perceptual_hash, f.perceptual_hash_algo, f.perceptual_hash_algo_version, \
     f.size, f.mtime, f.scan_time, f.verify_status, f.thumb_status, f.missing_status, f.media_info_json, \
     f.width, f.height";

/// [`FILE_COLUMNS_F`] 的列数。JOIN 查询若要在末尾追加列（如相册的 `added_at`），
/// 用它算出追加列的下标，避免把数字写死在两处。
pub(crate) const FILE_COLUMN_COUNT: usize = 20;

/// 待回填显示尺寸的一行（缺陷 0043 阶段 2）：只带定位与读取所需的最小字段。
///
/// `local_path` 来自 `sources`——回填要读文件头，而索引行只存源内相对路径。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PendingDimensionRow {
    pub file_id: String,
    pub relative_path: String,
    pub local_path: String,
}

impl RepoDb {
    /// 插入或更新文件索引行（按 `source_id + relative_path` 唯一索引冲突时更新，保留原 id）。
    ///
    /// **不再写 `files.subtype`**（D102 起该列已废弃，标记存 `file_marks`）：
    /// 这里恒写 `NULL`，把"标记"这件事完全交给 [`RepoDb::set_file_marks`]。
    /// 用户的标记因此不会被重扫打回（扫描只在标记**为空**时补默认值，见 `hp-scanner`）。
    pub fn upsert_file(&mut self, row: &FileIndexRow) -> HpResult<()> {
        // **语句缓存**（2026-11-23 扫描速度专项）：扫描期这一句每行都要执行一次，
        // 旧实现走 Connection::execute，等于每行重新 prepare + 编译一次 SQL。
        // 实测（20 000 行 19 参真实 files 表，WAL，synchronous 保持 FULL）：
        // 每行重新 prepare 104.7 µs → 复用编译结果 48.5 µs（2×）；再与「每 256 行一次提交」
        // 叠起来是 11.3 µs/行（约 9×）。
        let mut stmt = self
            .conn()
            .prepare_cached(
                "INSERT INTO files (id, source_id, relative_path, media_type, subtype,
                     content_hash, content_hash_algo, content_hash_algo_version,
                     perceptual_hash, perceptual_hash_algo, perceptual_hash_algo_version,
                     size, mtime, scan_time, imported_at, verify_status, thumb_status, missing_status, media_info_json,
                     width, height)
                 VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13, ?14, ?15, ?16, ?17,
                         ?18, ?19)
                 ON CONFLICT(source_id, relative_path) DO UPDATE SET
                     media_type = excluded.media_type,
                     content_hash = excluded.content_hash,
                     content_hash_algo = excluded.content_hash_algo,
                     content_hash_algo_version = excluded.content_hash_algo_version,
                     perceptual_hash = excluded.perceptual_hash,
                     perceptual_hash_algo = excluded.perceptual_hash_algo,
                     perceptual_hash_algo_version = excluded.perceptual_hash_algo_version,
                     size = excluded.size,
                     mtime = excluded.mtime,
                     scan_time = excluded.scan_time,
                     imported_at = COALESCE(files.imported_at, excluded.imported_at),
                     verify_status = excluded.verify_status,
                     thumb_status = excluded.thumb_status,
                     missing_status = excluded.missing_status,
                     media_info_json = excluded.media_info_json,
                     -- 宽高只有扫描/回填能提供；读不到时（excluded 为 NULL）保留既有值，
                     -- 免得一次读头失败的重扫把回填成果抹掉（0043）。
                     width = COALESCE(excluded.width, files.width),
                     height = COALESCE(excluded.height, files.height)",
            )
            .map_err(|e| store_err("准备写入文件索引", e))?;
        stmt.execute(params![
            row.id.as_str(),
            row.source_id.as_str(),
            row.relative_path,
            row.media_type.as_str(),
            row.content_hash,
            row.content_hash_algo,
            row.content_hash_algo_version,
            row.perceptual_hash,
            row.perceptual_hash_algo,
            row.perceptual_hash_algo_version,
            row.size,
            row.mtime,
            row.scan_time,
            row.verify_status.as_str(),
            row.thumb_status.as_i64(),
            row.missing_status,
            row.media_info_json,
            row.width,
            row.height,
        ])
        .map_err(|e| store_err("写入文件索引", e))?;
        Ok(())
    }

    /// 写入/清除某行的「仅索引」标记（`files.index_only`，迁移 0016）。
    ///
    /// 该列**不在 `FILE_COLUMNS` 里**（它不属于索引语义，见迁移注释），所以只能经由本方法
    /// 读写：扫描在写完行之后按 `Prepared::excluded` 调一次，代价是一条按主键的 UPDATE。
    pub fn set_file_index_only(&mut self, file_id: &str, index_only: bool) -> HpResult<()> {
        require_nonempty(file_id, "文件 ID")?;
        // 与 upsert_file 同款：扫描期这一句每行一次，语句缓存省掉重复编译。
        let mut stmt = self
            .conn()
            .prepare_cached("UPDATE files SET index_only = ?2 WHERE id = ?1")
            .map_err(|e| store_err("准备写入仅索引标记", e))?;
        stmt.execute(params![file_id, index_only as i64])
            .map_err(|e| store_err("写入仅索引标记", e))?;
        Ok(())
    }

    /// 清除一批文件行的**衍生产物**并把它们标成仅索引，返回实际更新行数。
    ///
    /// 清的是"能从内容重新算出来的大东西"：内容哈希（含算法与版本）、感知哈希、
    /// `media_info_json`、`thumb_status`。**不动** `relative_path` / `size` / `mtime` /
    /// `missing_status` / `width` / `height`，也不动 `file_marks`、`color_refs`、评分与
    /// 相册成员——索引与用户数据正是排除功能承诺"可还原"的那部分（D149）。
    ///
    /// 宽高刻意保留：回填任务按 `width IS NULL AND media_type = 'image'` 挑行，
    /// 清掉等于把被排除的图片排队送去解码，与"不产衍生产物"直接冲突（0043）。
    pub fn clear_file_derivatives(&mut self, file_ids: &[String]) -> HpResult<u64> {
        if file_ids.is_empty() {
            return Ok(0);
        }
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启衍生产物清理事务", e))?;
        let mut affected = 0u64;
        {
            let mut stmt = tx
                .prepare(
                    "UPDATE files SET
                         index_only = 1,
                         content_hash = NULL,
                         content_hash_algo = NULL,
                         content_hash_algo_version = NULL,
                         perceptual_hash = NULL,
                         perceptual_hash_algo = NULL,
                         perceptual_hash_algo_version = NULL,
                         media_info_json = NULL,
                         thumb_status = ?2
                     WHERE id = ?1",
                )
                .map_err(|e| store_err("准备衍生产物清理", e))?;
            for id in file_ids {
                affected += stmt
                    .execute(params![id, ThumbStatus::NotGenerated.as_i64()])
                    .map_err(|e| store_err("清理衍生产物", e))? as u64;
            }
        }
        tx.commit().map_err(|e| store_err("提交衍生产物清理", e))?;
        Ok(affected)
    }

    /// 列出某源内**落在被排除子树下、还挂着衍生产物**的行：`(file_id, content_hash)`。
    ///
    /// `index_only = 1` 的行已经在更早一轮清理过，跳过它们是"收敛"而不是"漏掉"：
    /// 这个方法每次扫描与每次排除都会跑，结果集必然逐轮变小。
    ///
    /// **注意谓词的极性**：[`EXCLUDED_PATH_PREDICATE`] 的语义是"**可见**"（它整体写作
    /// `NOT EXISTS`，相册成员、目录树都直接拿它当可见过滤用），所以这里要**取反**——
    /// 漏了那个 `NOT` 就会把"可见行"当成"待清理行"，清理逻辑会一行也捞不到。
    pub fn list_excluded_derivative_rows(
        &self,
        source_id: &str,
    ) -> HpResult<Vec<(String, String)>> {
        require_nonempty(source_id, "媒体源 ID")?;
        let sql = format!(
            "SELECT f.id, f.content_hash FROM files f
             WHERE f.source_id = ?1
               AND f.index_only = 0
               AND f.content_hash IS NOT NULL
               AND NOT {EXCLUDED_PATH_PREDICATE}"
        );
        let mut stmt = self
            .conn()
            .prepare(&sql)
            .map_err(|e| store_err("查询被排除行的衍生产物", e))?;
        let rows = stmt
            .query_map(params![source_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| store_err("读取被排除行的衍生产物", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析被排除行的衍生产物", e))?;
        Ok(rows)
    }

    /// 仓库内是否还有**可见**（未被排除、且未标成仅索引）的行引用这个内容哈希。
    ///
    /// 排除清理的第一问：这份内容的缩略图缓存还有别人要用吗。有（同一内容的可见副本）
    /// 就**留着**——缓存文件按内容寻址，删掉会让可见那张图下次请求时白白重建；
    /// 没有才删。谓词与查询同源（[EXCLUDED_PATH_PREDICATE]），因此被排除子树里的其它行
    /// 天然不参与计数，不会把"自己"算成引用。
    ///
    /// 注意范围是**单个仓库库**：缩略图缓存根本是进程级共享（跨仓库），所以这里返回
    /// `false` 只说明"本仓库没人要"，别的仓库若引用同一哈希，下次请求会按需重建——
    /// 缓存是可再生产物（`ThumbnailCache::purge_hash` 会按哈希清，命中不到就下次重建）。
    pub fn has_visible_content_hash(&self, content_hash: &str) -> HpResult<bool> {
        require_nonempty(content_hash, "内容哈希")?;
        let sql = format!(
            "SELECT 1 FROM files f
             WHERE f.content_hash = ?1 AND f.index_only = 0 AND {EXCLUDED_PATH_PREDICATE}
             LIMIT 1"
        );
        let found: Option<i64> = self
            .conn()
            .query_row(&sql, params![content_hash], |row| row.get(0))
            .optional()
            .map_err(|e| store_err("查询哈希可见引用", e))?;
        Ok(found.is_some())
    }

    /// 按文件 ID 查询索引行；不存在返回 `None`。
    pub fn get_file(&self, file_id: &str) -> HpResult<Option<FileIndexRow>> {
        let mut row = self
            .conn()
            .query_row(
                &format!("SELECT {FILE_COLUMNS} FROM files WHERE id = ?1"),
                params![file_id],
                row_to_file,
            )
            .optional()
            .map_err(|e| store_err("查询文件索引", e))?;
        if let Some(file) = row.as_mut() {
            load_marks_for(self.conn(), std::slice::from_mut(file))?;
        }
        Ok(row)
    }

    /// 按 `source_id + relative_path` 查询索引行；不存在返回 `None`。
    pub fn get_file_by_path(
        &self,
        source_id: &str,
        relative_path: &str,
    ) -> HpResult<Option<FileIndexRow>> {
        let mut row = self
            .conn()
            .query_row(
                &format!(
                    "SELECT {FILE_COLUMNS} FROM files WHERE source_id = ?1 AND relative_path = ?2"
                ),
                params![source_id, relative_path],
                row_to_file,
            )
            .optional()
            .map_err(|e| store_err("按路径查询文件索引", e))?;
        if let Some(file) = row.as_mut() {
            load_marks_for(self.conn(), std::slice::from_mut(file))?;
        }
        Ok(row)
    }

    /// 查找所有内容哈希一致的文件（用于移动/重命名识别与重复候选）。
    pub fn find_files_by_content_hash(&self, content_hash: &str) -> HpResult<Vec<FileIndexRow>> {
        let mut stmt = self
            .conn()
            .prepare(&format!(
                "SELECT {FILE_COLUMNS} FROM files WHERE content_hash = ?1"
            ))
            .map_err(|e| store_err("按内容哈希查询文件", e))?;
        let mut rows = stmt
            .query_map(params![content_hash], row_to_file)
            .map_err(|e| store_err("读取内容哈希查询结果", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析内容哈希查询结果", e))?;
        load_marks_for(self.conn(), &mut rows)?;
        Ok(rows)
    }

    /// 列出某媒体源下全部文件索引行。
    pub fn list_files_by_source(&self, source_id: &str) -> HpResult<Vec<FileIndexRow>> {
        let mut stmt = self
            .conn()
            .prepare(&format!(
                "SELECT {FILE_COLUMNS} FROM files WHERE source_id = ?1"
            ))
            .map_err(|e| store_err("查询源文件列表", e))?;
        let mut rows = stmt
            .query_map(params![source_id], row_to_file)
            .map_err(|e| store_err("读取源文件列表", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析源文件列表", e))?;
        load_marks_for(self.conn(), &mut rows)?;
        Ok(rows)
    }

    /// 列出某媒体源下全部文件的相对路径（仅取 `relative_path` 列，目录树构建用）。
    pub fn list_relative_paths_by_source(&self, source_id: &str) -> HpResult<Vec<String>> {
        let mut stmt = self
            .conn()
            .prepare("SELECT relative_path FROM files WHERE source_id = ?1 AND missing_status = 0")
            .map_err(|e| store_err("查询源文件相对路径", e))?;
        let rows = stmt
            .query_map(params![source_id], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取源文件相对路径", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析源文件相对路径", e))?;
        Ok(rows)
    }

    /// 列出某媒体源**扫描准备阶段**需要的全部既有行（一条 JOIN + 分批装载标记）。
    ///
    /// 取代"逐文件 `get_file_by_path` + 每图 `get_color_ref`"：`files LEFT JOIN color_refs`
    /// 一次拿到哈希与调色板行，标记再按 [`MARK_LOOKUP_CHUNK`] 一批装载。
    pub fn list_files_for_scan(&self, source_id: &str) -> HpResult<Vec<ScanPrepareRow>> {
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT f.id, f.relative_path, f.size, f.mtime, f.content_hash, f.index_only,
                        c.color_json, f.missing_status, f.thumb_status, f.perceptual_hash,
                        f.perceptual_hash_algo_version
                 FROM files f LEFT JOIN color_refs c ON c.file_id = f.id
                 WHERE f.source_id = ?1",
            )
            .map_err(|e| store_err("查询扫描准备行", e))?;
        let mut rows = stmt
            .query_map(params![source_id], |row| {
                Ok(ScanPrepareRow {
                    id: row.get(0)?,
                    relative_path: row.get(1)?,
                    size: row.get(2)?,
                    mtime: row.get(3)?,
                    content_hash: row.get(4)?,
                    marks: Vec::new(),
                    index_only: row.get::<_, i64>(5)? != 0,
                    color_json: row.get(6)?,
                    missing_status: row.get(7)?,
                    // 越界/未知取值按"未生成"处理：多一次重算，不会把已有缩略图判成好。
                    thumb_status: ThumbStatus::from_i64(row.get(8)?)
                        .unwrap_or(ThumbStatus::NotGenerated),
                    perceptual_hash: row.get(9)?,
                    perceptual_hash_algo_version: row.get(10)?,
                })
            })
            .map_err(|e| store_err("读取扫描准备行", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析扫描准备行", e))?;
        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        let mut marks = load_marks_map(self.conn(), &ids)?;
        for row in rows.iter_mut() {
            if let Some(found) = marks.remove(row.id.as_str()) {
                row.marks = found;
            }
        }
        Ok(rows)
    }

    /// 列出某媒体源下**落在某个目录子树里**的扫描准备行（按需扫描用）。
    ///
    /// 与 [`Self::list_files_for_scan`] 的区别只有**范围**：后者取全源，
    /// 前者只取 `relative_path` 以 `<dir_prefix>/` 开头的那些（含更深子目录）。
    ///
    /// **为什么按需扫描不能用全源快照**：一个源几万行，按需扫一个程序目录却把
    /// 全源拉进内存是纯浪费（而且那几万行**大多与本次扫描无关**）。
    ///
    /// 前缀语义与 `hp-pathrule` 一致（`a/b` 命中 `a/b` 与 `a/b/...`，**不**命中 `a/bc`）：
    /// SQL 侧用 `substr(...) = ?2 || '/'` 表达。
    pub fn list_files_for_scan_in_subtree(
        &self,
        source_id: &str,
        dir_prefix: &str,
    ) -> HpResult<Vec<ScanPrepareRow>> {
        let prefix = dir_prefix.trim_matches('/').replace('\\', "/");
        if prefix.is_empty() {
            return self.list_files_for_scan(source_id);
        }
        // 使用左闭右开范围 `[prefix/, prefix0)` 命中 `idx_files_source_path(source_id, relative_path)`。
        // ASCII `'/'` = 47, `'0'` = 48，严格等价于以 `prefix/` 开头。
        let lower = format!("{prefix}/");
        let upper = format!("{prefix}0");
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT f.id, f.relative_path, f.size, f.mtime, f.content_hash, f.index_only,
                        c.color_json, f.missing_status, f.thumb_status, f.perceptual_hash,
                        f.perceptual_hash_algo_version
                 FROM files f LEFT JOIN color_refs c ON c.file_id = f.id
                 WHERE f.source_id = ?1 AND f.relative_path >= ?2 AND f.relative_path < ?3",
            )
            .map_err(|e| store_err("查询子树扫描准备行", e))?;
        let mut rows = stmt
            .query_map(params![source_id, lower, upper], |row| {
                Ok(ScanPrepareRow {
                    id: row.get(0)?,
                    relative_path: row.get(1)?,
                    size: row.get(2)?,
                    mtime: row.get(3)?,
                    content_hash: row.get(4)?,
                    marks: Vec::new(),
                    index_only: row.get::<_, i64>(5)? != 0,
                    color_json: row.get(6)?,
                    missing_status: row.get(7)?,
                    thumb_status: ThumbStatus::from_i64(row.get(8)?)
                        .unwrap_or(ThumbStatus::NotGenerated),
                    perceptual_hash: row.get(9)?,
                    perceptual_hash_algo_version: row.get(10)?,
                })
            })
            .map_err(|e| store_err("读取子树扫描准备行", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析子树扫描准备行", e))?;
        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        let mut marks = load_marks_map(self.conn(), &ids)?;
        for row in rows.iter_mut() {
            if let Some(found) = marks.remove(row.id.as_str()) {
                row.marks = found;
            }
        }
        Ok(rows)
    }

    /// 列出某媒体源下全部文件的 `(id, relative_path)`（缺失检测用）。
    ///
    /// 与 [`Self::list_relative_paths_by_source`] 只差一列 `id`，但用途不同：目录树只要路径，
    /// 缺失检测要按 id 回写状态。旧实现走 `list_files_by_source`（20 列 + marks），
    /// 这里的成本只有它的零头。
    pub fn list_file_locations_by_source(
        &self,
        source_id: &str,
    ) -> HpResult<Vec<SourceFileLocation>> {
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT id, relative_path, missing_status, content_hash \
                 FROM files WHERE source_id = ?1",
            )
            .map_err(|e| store_err("查询源文件位置", e))?;
        let rows = stmt
            .query_map(params![source_id], |row| {
                Ok(SourceFileLocation {
                    id: row.get(0)?,
                    relative_path: row.get(1)?,
                    missing_status: row.get(2)?,
                    content_hash: row.get(3)?,
                })
            })
            .map_err(|e| store_err("读取源文件位置", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析源文件位置", e))?;
        Ok(rows)
    }

    /// 列出仓库库内全部文件索引行（定期全量校验兜底用）。
    pub fn list_all_files(&self) -> HpResult<Vec<FileIndexRow>> {
        let mut stmt = self
            .conn()
            .prepare(&format!("SELECT {FILE_COLUMNS} FROM files"))
            .map_err(|e| store_err("查询全部文件", e))?;
        let mut rows = stmt
            .query_map([], row_to_file)
            .map_err(|e| store_err("读取全部文件", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析全部文件", e))?;
        load_marks_for(self.conn(), &mut rows)?;
        Ok(rows)
    }

    /// 按仓库分页查询文件索引（**游标分页**，D78；可选媒体类型集合 / 媒体源 / 目录前缀过滤）。
    ///
    /// `dir_prefix` 非空时仅返回 `relative_path` 以 `<dir_prefix>/` 开头的文件（含更深子目录）。
    /// `media_types` **空 = 不筛**（D95：集合语义见 [`FileQueryFilter`]）。
    ///
    /// 落在**被排除子目录**（`source_exclusion`，D149）下的行一律不返回：排除是视图级
    /// 软隐藏，索引行本身仍在库里，所以过滤必须做在查询里而不是"查完再删"。
    /// 判定口径由 [`EXCLUDED_PATH_PREDICATE`] 单点定义，与相册成员查询、目录树同源。
    ///
    /// **排序键（游标的依据，契约要求写明）**：`(relative_path, source_id, id)` **升序**。
    /// - `relative_path` 单独**不是**全序：同一仓库下两个源可以有同名相对路径，
    ///   所以必须带上 `source_id`；`id` 是主键，保证同一 `(源, 路径)`（唯一索引）下也不含糊。
    /// - 游标是**键集游标**（keyset），不是 `OFFSET`：库内容在翻页途中变动（扫描新增/删除）
    ///   时不会漏项或重复——这正是 D78 换掉 `offset` 的原因。
    ///
    /// 返回 `(本页行, 下一页游标)`；`next_cursor = None` 表示已到末页。
    /// 实现取 `limit + 1` 行来判断"还有没有下一页"，因此**不会**多返回一行。
    pub fn query_files(
        &self,
        repo_id: &str,
        filter: &FileQueryFilter<'_>,
        cursor: Option<&FileQueryCursor>,
        limit: i64,
    ) -> HpResult<(Vec<FileIndexRow>, Option<FileQueryCursor>)> {
        require_nonempty(repo_id, "仓库 ID")?;
        let limit = limit.clamp(1, FILE_QUERY_MAX_LIMIT);
        let dir_bounds = filter.dir_prefix.filter(|p| !p.trim().is_empty()).map(|p| {
            let clean = p.trim_matches('/').replace('\\', "/");
            (format!("{clean}/"), format!("{clean}0"))
        });
        let (dir_lower, dir_upper) = match dir_bounds {
            Some((lo, hi)) => (Some(lo), Some(hi)),
            None => (None, None),
        };
        // 媒体类型集合 → 固定旗标：SQL 静态、参数个数固定。
        let want_image = filter.media_types.contains(&MediaType::Image) as i64;
        let want_video = filter.media_types.contains(&MediaType::Video) as i64;
        let want_audio = filter.media_types.contains(&MediaType::Audio) as i64;
        let want_text = filter.media_types.contains(&MediaType::Text) as i64;
        let want_pdf = filter.media_types.contains(&MediaType::Pdf) as i64;
        let want_program = filter.media_types.contains(&MediaType::Program) as i64;
        let want_archive = filter.media_types.contains(&MediaType::Archive) as i64;
        let want_folder = filter.media_types.contains(&MediaType::Folder) as i64;
        // 键集谓词：`(relative_path, source_id, id) > (游标三元组)`，展开写以避开行值比较的方言差异。
        let after = cursor.map(|_| {
            "(f.relative_path > ?10
              OR (f.relative_path = ?10
                  AND (f.source_id > ?11
                       OR (f.source_id = ?11 AND f.id > ?12))))"
        });
        let sql = format!(
            "SELECT {FILE_COLUMNS_F}
             FROM files f JOIN sources s ON s.id = f.source_id
             WHERE s.repo_id = ?1
               AND s.mounted = 1
               AND f.missing_status = 0
               AND ((?2 = 0 AND ?3 = 0 AND ?4 = 0 AND ?5 = 0 AND ?6 = 0 AND ?14 = 0 AND ?15 = 0 AND ?16 = 0)
                    OR (?2 = 1 AND f.media_type = 'image')
                    OR (?3 = 1 AND f.media_type = 'video')
                    OR (?4 = 1 AND f.media_type = 'audio')
                    OR (?5 = 1 AND f.media_type = 'text')
                    OR (?6 = 1 AND f.media_type = 'pdf')
                    OR (?14 = 1 AND f.media_type = 'program')
                    OR (?15 = 1 AND f.media_type = 'archive')
                    OR (?16 = 1 AND f.media_type = 'folder'))
               AND (?7 IS NULL OR f.source_id = ?7)
               AND (?8 IS NULL OR (f.relative_path >= ?8 AND f.relative_path < ?17))
               AND (?9 = 0 OR {after})
               AND {excluded}
             ORDER BY f.relative_path, f.source_id, f.id
             LIMIT ?13",
            after = after.unwrap_or("1 = 1"),
            excluded = EXCLUDED_PATH_PREDICATE
        );
        let mut stmt = self
            .conn()
            .prepare(&sql)
            .map_err(|e| store_err("查询文件列表", e))?;
        let cursor = cursor.cloned().unwrap_or_default();
        let rows = stmt
            .query_map(
                params![
                    repo_id,
                    want_image,
                    want_video,
                    want_audio,
                    want_text,
                    want_pdf,
                    filter.source_id,
                    dir_lower,
                    if cursor.is_empty() { 0 } else { 1 },
                    cursor.relative_path,
                    cursor.source_id,
                    cursor.id,
                    limit + 1,
                    // `?14` = `want_program`, `?15` = `want_archive`, `?16` = `want_folder`, `?17` = `dir_upper`
                    want_program,
                    want_archive,
                    want_folder,
                    dir_upper
                ],
                row_to_file,
            )
            .map_err(|e| store_err("读取文件列表", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析文件列表", e))?;

        let mut rows = rows;
        let has_more = rows.len() as i64 > limit;
        if has_more {
            rows.truncate(limit as usize);
        }
        let next_cursor = if has_more {
            rows.last().map(|row| FileQueryCursor {
                relative_path: row.relative_path.clone(),
                source_id: row.source_id.as_str().to_string(),
                id: row.id.as_str().to_string(),
            })
        } else {
            None
        };
        // 标记**批量**装载（只对本页的这几十行查一次，不是每行一次）。
        load_marks_for(self.conn(), &mut rows)?;
        Ok((rows, next_cursor))
    }

    /// 更新文件路径（移动/重命名且内容哈希一致时，保留 id 与解释数据，RFC 0001）。
    ///
    /// **同时把 `missing_status` 归零、`verify_status` 写回 `ok`**：本方法只在
    /// "文件确实还在、只是换了位置"时被调用（扫描的移动识别），因此这一行此刻
    /// **是可见的**。不归零的话，重新定位后的文件仍带着旧路径留下的缺失标记，
    /// 会被 `file.query` / 相册成员 / 目录树的 `missing_status = 0` 过滤挡住——
    /// 用户看到的是"文件回来了却还是点不开"。
    pub fn update_file_path(
        &mut self,
        file_id: &str,
        source_id: &str,
        relative_path: &str,
    ) -> HpResult<()> {
        self.conn()
            .execute(
                "UPDATE files SET source_id = ?2, relative_path = ?3,                         missing_status = 0, verify_status = 'ok' WHERE id = ?1",
                params![file_id, source_id, relative_path],
            )
            .map_err(|e| store_err("更新文件路径", e))?;
        Ok(())
    }

    /// 列出某文件的全部标记（按 `mark` 升序）。
    pub fn list_file_marks(&self, file_id: &str) -> HpResult<Vec<FileMark>> {
        let mut stmt = self
            .conn()
            .prepare("SELECT mark FROM file_marks WHERE file_id = ?1 ORDER BY mark")
            .map_err(|e| store_err("查询文件标记", e))?;
        let rows = stmt
            .query_map(params![file_id], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取文件标记", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析文件标记", e))?;
        Ok(rows.into_iter().map(FileMark::from_raw).collect())
    }

    /// **添加**一个标记（幂等：已存在即为无操作）。
    ///
    /// 标记是**多值**的（D102）：一个文件可以同时带 `book` 与 `manga`，
    /// 因此这里是"加一条"而不是"改成一个"。用户口径的"可以交叉"就落在这一点上。
    pub fn add_file_mark(&mut self, file_id: &str, mark: &str) -> HpResult<()> {
        self.conn()
            .execute(
                "INSERT OR IGNORE INTO file_marks (file_id, mark, added_at) VALUES (?1, ?2, ?3)",
                params![file_id, mark, now_iso()],
            )
            .map_err(|e| store_err("添加文件标记", e))?;
        Ok(())
    }

    /// **移除**一个标记（幂等：本来没有即为无操作）。
    pub fn remove_file_mark(&mut self, file_id: &str, mark: &str) -> HpResult<()> {
        self.conn()
            .execute(
                "DELETE FROM file_marks WHERE file_id = ?1 AND mark = ?2",
                params![file_id, mark],
            )
            .map_err(|e| store_err("移除文件标记", e))?;
        Ok(())
    }

    /// 批量增删标记（图书预览的右键入口用；单事务提交，返回实际改动的文件数）。
    ///
    /// `add` / `remove` 各自幂等，因此重复点击不会累积出重复行，
    /// "打上已打上的标记"也不算失败（与 `file.trash` 对不存在的 id 静默跳过同口径）。
    pub fn set_file_marks(
        &mut self,
        file_ids: &[String],
        add: &[String],
        remove: &[String],
    ) -> HpResult<u64> {
        if file_ids.is_empty() || (add.is_empty() && remove.is_empty()) {
            return Ok(0);
        }
        self.begin_write_batch()?;
        let result = (|| -> HpResult<u64> {
            let mut changed = 0u64;
            for file_id in file_ids {
                let mut touched = false;
                for mark in add {
                    let n = self
                        .conn()
                        .execute(
                            "INSERT OR IGNORE INTO file_marks (file_id, mark, added_at) VALUES (?1, ?2, ?3)",
                            params![file_id, mark, now_iso()],
                        )
                        .map_err(|e| store_err("写入文件标记", e))?;
                    if n > 0 {
                        touched = true;
                    }
                }
                for mark in remove {
                    let n = self
                        .conn()
                        .execute(
                            "DELETE FROM file_marks WHERE file_id = ?1 AND mark = ?2",
                            params![file_id, mark],
                        )
                        .map_err(|e| store_err("移除文件标记", e))?;
                    if n > 0 {
                        touched = true;
                    }
                }
                if touched {
                    changed += 1;
                }
            }
            Ok(changed)
        })();
        match result {
            Ok(changed) => {
                self.commit_write_batch()?;
                Ok(changed)
            }
            Err(err) => {
                let _ = self.rollback_write_batch();
                Err(err)
            }
        }
    }

    /// 级联删除仓库内所有对象（文件/程序）上的指定标记，返回移除的关联行数。
    ///
    /// 用于删除仓库级自定义标记（`custom:<名称>`）时同步清理 `file_marks`。
    pub fn purge_file_mark(&mut self, mark: &str) -> HpResult<u64> {
        let n = self
            .conn()
            .execute("DELETE FROM file_marks WHERE mark = ?1", params![mark])
            .map_err(|e| store_err("清理文件标记", e))?;
        Ok(n as u64)
    }

    /// 按 `(源, 相对路径)` 查一行索引（实时监听用：把磁盘路径换算成库内文件）。
    ///
    /// 同一源内 `relative_path` 唯一（`0018`/D11 的全量索引口径），因此最多一行。
    pub fn find_file_by_source_path(
        &self,
        source_id: &str,
        relative_path: &str,
    ) -> HpResult<Option<FileIndexRow>> {
        let mut stmt = self
            .conn()
            .prepare(&format!(
                "SELECT {FILE_COLUMNS} FROM files WHERE source_id = ?1 AND relative_path = ?2"
            ))
            .map_err(|e| store_err("按路径查询文件", e))?;
        let mut rows = stmt
            .query_map(params![source_id, relative_path], row_to_file)
            .map_err(|e| store_err("按路径查询文件", e))?;
        match rows.next() {
            Some(Ok(mut row)) => {
                load_marks_for(self.conn(), std::slice::from_mut(&mut row))?;
                Ok(Some(row))
            }
            Some(Err(e)) => Err(store_err("读取文件行", e)),
            None => Ok(None),
        }
    }

    /// 只更新缺失标记（实时监听用；不动 `verify_status`——监听不是校验）。
    pub fn set_file_missing(&mut self, file_id: &str, missing_status: i64) -> HpResult<()> {
        self.conn()
            .execute(
                "UPDATE files SET missing_status = ?2 WHERE id = ?1",
                params![file_id, missing_status],
            )
            .map_err(|e| store_err("更新缺失标记", e))?;
        Ok(())
    }

    /// 统计待回填显示尺寸的图片行数（`width IS NULL`，缺陷 0043 阶段 2）。
    ///
    /// 回填任务的**总量口径**：`NULL` 就是"还没索引到尺寸"，与 `0` 无关。
    ///
    /// **只挑 `media_type = 'image'`**：这一条同时把程序行（`relative_path` 指向**目录**，
    /// D262）挡在外面——程序行不该被"读文件头"，它连文件都不是。回填与派生数据的
    /// 关系是"只对图片有意义"，因此这里不需要额外的 `!= 'program'` 判（多一道判也会漂移）。
    pub fn count_pending_dimensions(&self) -> HpResult<i64> {
        self.conn()
            .query_row(
                "SELECT COUNT(*) FROM files WHERE media_type = 'image' AND width IS NULL \
                   AND missing_status = 0",
                [],
                |r| r.get(0),
            )
            .map_err(|e| store_err("统计待回填尺寸", e))
    }

    /// 取一批待回填显示尺寸的图片（按 `id` 升序，**键集分页**）。
    ///
    /// 为什么要 `after_id` 而不是"反复查 `width IS NULL` 的前 N 条"：读头失败的行
    /// **仍然是 `NULL`**，只按前 N 条查会在同一批坏文件上打转（一个坏文件就能把回填
    /// 卡死在这一页）。键集前进让每行在本轮**至多被尝试一次**，失败留到下次打开仓库。
    pub fn next_pending_dimensions(
        &self,
        after_id: Option<&str>,
        limit: i64,
    ) -> HpResult<Vec<PendingDimensionRow>> {
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT f.id, f.relative_path, s.local_path \
                 FROM files f JOIN sources s ON s.id = f.source_id \
                 WHERE f.media_type = 'image' AND f.width IS NULL \
                   AND f.missing_status = 0 \
                   AND (?1 IS NULL OR f.id > ?1) \
                 ORDER BY f.id LIMIT ?2",
            )
            .map_err(|e| store_err("查询待回填尺寸", e))?;
        let rows = stmt
            .query_map(params![after_id, limit], |r| {
                Ok(PendingDimensionRow {
                    file_id: r.get(0)?,
                    relative_path: r.get(1)?,
                    local_path: r.get(2)?,
                })
            })
            .map_err(|e| store_err("查询待回填尺寸", e))?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| store_err("读取待回填尺寸", e))?);
        }
        Ok(out)
    }

    /// 回填写入显示尺寸；**只在仍为 `NULL` 时写**，返回是否真的写入了。
    ///
    /// 条件更新是"回填与扫描互不覆盖"的另一半：扫描可能刚刚写入了同一行，
    /// 回填读到的是旧目录、稍后到达，此时不得用同一份（或更旧的）结果覆盖它。
    pub fn backfill_dimensions(
        &mut self,
        file_id: &str,
        width: u32,
        height: u32,
    ) -> HpResult<bool> {
        let changed = self
            .conn()
            .execute(
                "UPDATE files SET width = ?2, height = ?3 WHERE id = ?1 AND width IS NULL",
                params![file_id, i64::from(width), i64::from(height)],
            )
            .map_err(|e| store_err("回填显示尺寸", e))?;
        Ok(changed > 0)
    }

    /// 更新文件校验状态与缺失标记（扫描校验/失效标记用）。
    pub fn update_file_status(
        &mut self,
        file_id: &str,
        verify_status: VerifyStatus,
        missing_status: i64,
    ) -> HpResult<()> {
        self.conn()
            .execute(
                "UPDATE files SET verify_status = ?2, missing_status = ?3 WHERE id = ?1",
                params![file_id, verify_status.as_str(), missing_status],
            )
            .map_err(|e| store_err("更新文件校验状态", e))?;
        Ok(())
    }

    /// 更新文件缩略图状态（抽帧结果写回）。
    pub fn update_file_thumb_status(
        &mut self,
        file_id: &str,
        thumb_status: ThumbStatus,
    ) -> HpResult<()> {
        self.conn()
            .execute(
                "UPDATE files SET thumb_status = ?2 WHERE id = ?1",
                params![file_id, thumb_status.as_i64()],
            )
            .map_err(|e| store_err("更新缩略图状态", e))?;
        Ok(())
    }

    /// 批量删除文件索引行及其**全部**引用数据（标签 / 自动标签 / 标记 / 评分 / 色彩 /
    /// 封面 / 批注 / 相册成员 / 同步排除）。
    ///
    /// 清表清单直接复用卸载源的那张 [`crate::purge_repo::DERIVED_TABLES`]：两处若各写一份，
    /// 迟早会像 D233 修复前那样漏表（`delete_files` 当时只清 5 张，删一张被批注过的图会
    /// 留下指向已删文件的孤儿行）。`files` 的外键不保证级联生效，因此这里显式逐表清。
    ///
    /// 返回删除的文件行数。
    pub fn delete_files(&mut self, file_ids: &[String]) -> HpResult<u64> {
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启文件删除事务", e))?;
        let mut deleted = 0u64;
        for file_id in file_ids {
            for table in crate::purge_repo::DERIVED_TABLES {
                tx.execute(
                    &format!("DELETE FROM {table} WHERE file_id = ?1"),
                    params![file_id],
                )
                .map_err(|e| store_err("删除文件关联数据", e))?;
            }
            let n = tx
                .execute("DELETE FROM files WHERE id = ?1", params![file_id])
                .map_err(|e| store_err("删除文件索引", e))?;
            deleted += n as u64;
        }
        tx.commit().map_err(|e| store_err("提交文件删除事务", e))?;
        Ok(deleted)
    }

    /// 统计仓库库内文件索引行数。
    pub fn count_files(&self) -> HpResult<i64> {
        self.conn()
            .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))
            .map_err(|e| store_err("统计文件数", e))
    }
}

/// 文件行映射：`FILE_COLUMNS_F` 的列顺序 → [`FileIndexRow`]。
///
/// `pub(crate)`：相册分页查询在同一 SELECT 末尾追加 `added_at`，
/// 复用这里的 0..18 列映射，保证两处对"文件行长什么样"的理解不会漂移。
///
/// **标记不在本函数里装载**（D102）：它存在 `file_marks` 一对多表，需要**批量**取
/// （逐行一条 SQL 会让列表查询变成 N+1）；调用方用 [`load_marks_for`] 补齐。
/// 这里给 `marks: Vec::new()`，因此**直接**用本函数拿到行的调用方要自己调
/// [`load_marks_for`]（仓储的公开查询方法都已经做了）。
pub(crate) fn row_to_file(row: &Row) -> rusqlite::Result<FileIndexRow> {
    let id: String = row.get(0)?;
    let source_id: String = row.get(1)?;
    let relative_path: String = row.get(2)?;
    let media_type: String = row.get(3)?;
    // 第 4 列是**已废弃**的 `files.subtype`：刻意不读（标记改存 `file_marks`）。
    // 保留占位是为了让后续列下标不变（`FILE_COLUMN_COUNT` 被相册分页用于算追加列）。
    let content_hash: Option<String> = row.get(5)?;
    let content_hash_algo: Option<String> = row.get(6)?;
    let content_hash_algo_version: Option<i64> = row.get(7)?;
    let perceptual_hash: Option<String> = row.get(8)?;
    let perceptual_hash_algo: Option<String> = row.get(9)?;
    let perceptual_hash_algo_version: Option<i64> = row.get(10)?;
    let size: i64 = row.get(11)?;
    let mtime: String = row.get(12)?;
    let scan_time: String = row.get(13)?;
    let verify_status: String = row.get(14)?;
    let thumb_status: i64 = row.get(15)?;
    let missing_status: i64 = row.get(16)?;
    let media_info_json: Option<String> = row.get(17)?;
    // 18/19：图片显示宽高（0043，可空）。非图片行恒为 NULL。
    let width: Option<i64> = row.get(18)?;
    let height: Option<i64> = row.get(19)?;

    Ok(FileIndexRow {
        id: FileId::from_raw(id),
        source_id: SourceId::from_raw(source_id),
        relative_path,
        media_type: MediaType::from_str(&media_type).unwrap_or(MediaType::Image),
        marks: Vec::new(),
        content_hash,
        content_hash_algo,
        content_hash_algo_version,
        perceptual_hash,
        perceptual_hash_algo,
        perceptual_hash_algo_version,
        size,
        mtime,
        scan_time,
        verify_status: VerifyStatus::from_str(&verify_status).unwrap_or(VerifyStatus::Changed),
        thumb_status: ThumbStatus::from_i64(thumb_status).unwrap_or(ThumbStatus::NotGenerated),
        missing_status,
        media_info_json,
        width: width.and_then(|v| u32::try_from(v).ok()),
        height: height.and_then(|v| u32::try_from(v).ok()),
    })
}

/// 批量装载标记时**单条查询的 id 上限**。
///
/// SQLite 的复合查询变量上限是 32766（更老的版本只有 999）。旧实现把所有行一次性拼成
/// `?1..?N`，于是源文件数一旦超过上限，`list_files_by_source` 会直接抛
/// `too many SQL variables`——扫描的最后一米（缺失检测）在大源上必然失败。
/// 取 900 是一个两边都安全的块大小，且远小于上限、不影响查询计划。
const MARK_LOOKUP_CHUNK: usize = 900;

/// **批量**为文件行装载标记（一次查全部，避免逐行 SQL 的 N+1）。
///
/// `file_marks` 是 `(file_id, mark)` 一对多表；返回的每个 `row.marks` 按 `mark` 升序，
/// 保证同一份数据两次读出来顺序一致（便于比较与断言）。
pub(crate) fn load_marks_for(conn: &Connection, rows: &mut [FileIndexRow]) -> HpResult<()> {
    if rows.is_empty() {
        return Ok(());
    }
    let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
    let mut by_id = load_marks_map(conn, &ids)?;
    for row in rows.iter_mut() {
        if let Some(marks) = by_id.remove(row.id.as_str()) {
            row.marks = marks;
        }
    }
    Ok(())
}

/// 按 id 批量装载标记，返回 `file_id -> marks`（每个 `Vec` 内按 `mark` 升序）。
///
/// 内部按 [`MARK_LOOKUP_CHUNK`] 分块查询：单条 SQL 的占位符数量与**行数**脱钩，
/// 大源（>3 万文件）不再撞 SQLite 的变量上限。
pub(crate) fn load_marks_map(
    conn: &Connection,
    ids: &[&str],
) -> HpResult<std::collections::HashMap<String, Vec<FileMark>>> {
    let mut by_id: std::collections::HashMap<String, Vec<FileMark>> =
        std::collections::HashMap::new();
    for chunk in ids.chunks(MARK_LOOKUP_CHUNK) {
        let placeholders = (1..=chunk.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql = format!(
            "SELECT file_id, mark FROM file_marks WHERE file_id IN ({placeholders}) ORDER BY file_id, mark"
        );
        let mut stmt = conn
            .prepare(&sql)
            .map_err(|e| store_err("查询文件标记", e))?;
        let pairs = stmt
            .query_map(rusqlite::params_from_iter(chunk.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| store_err("查询文件标记", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("查询文件标记", e))?;
        for (file_id, mark) in pairs {
            by_id
                .entry(file_id)
                .or_default()
                .push(FileMark::from_raw(mark));
        }
    }
    Ok(by_id)
}
