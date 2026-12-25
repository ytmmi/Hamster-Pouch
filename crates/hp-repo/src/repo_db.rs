//! 仓库库：每仓库一个 SQLite 文件；创建/打开/关闭/schema 版本（RFC 0003 第 3 节）。

use std::path::Path;

use hp_core::{HpError, HpResult};
use rusqlite::{Connection, OptionalExtension, params};

use hp_db::{now_iso, require_nonempty, store_err};

/// 仓库库迁移脚本（按版本升序）。
const REPO_MIGRATIONS: &[&str] = &[
    include_str!("../migrations/repo/0001_init.sql"),
    include_str!("../migrations/repo/0002_media_info.sql"),
    include_str!("../migrations/repo/0003_plugin_ai.sql"),
    include_str!("../migrations/repo/0004_split_tag_tables.sql"),
    include_str!("../migrations/repo/0005_tag_relations.sql"),
    include_str!("../migrations/repo/0006_blueprint.sql"),
    include_str!("../migrations/repo/0007_album_member_file_index.sql"),
    include_str!("../migrations/repo/0008_text_subtype.sql"),
    include_str!("../migrations/repo/0009_file_covers.sql"),
    include_str!("../migrations/repo/0010_file_marks.sql"),
    // 阅读批注（书签 / 笔记 / 高亮）：2026-10-16，D113。
    include_str!("../migrations/repo/0011_reader_annotations.sql"),
    // 同步相册的源镜像树 + 成员排除留痕：D128。
    include_str!("../migrations/repo/0012_album_sync_mirror.sql"),
    // 相册同级排序位：D132。
    include_str!("../migrations/repo/0013_album_sort_order.sql"),
    // 媒体源子目录排除（软排除，可恢复）：D149。
    include_str!("../migrations/repo/0014_source_exclusion.sql"),
    // 图片宽高进索引（显示尺寸，可空、可回填）：0043，2026-11-11 第 37 轮裁决。
    include_str!("../migrations/repo/0015_image_dimensions.sql"),
    // 被排除子树的「仅索引」标记（排除时清衍生产物）：2026-11-12。
    include_str!("../migrations/repo/0016_index_only.sql"),
    // 程序实体扩展表 + 运行明细（`programs` / `program_runs`）：D262，2026-12-08。
    include_str!("../migrations/repo/0017_programs.sql"),
    // 程序目录的内容范围（`programs.scan_scope`）：D263，2026-12-10。
    include_str!("../migrations/repo/0018_program_scan_scope.sql"),
    // 程序忽略清单（`program_ignores`）：全自动扫描的防复发忽略表。
    include_str!("../migrations/repo/0019_program_ignores.sql"),
    include_str!("../migrations/repo/0020_reset_program_icons.sql"),
    // 数据统计：files.imported_at + media_play_sessions。
    include_str!("../migrations/repo/0021_stats_and_playback.sql"),
    // 默认蓝图 origin 字段（'user' | 'seeded'）与只读保护。
    include_str!("../migrations/repo/0022_default_blueprint_origin.sql"),
    // 作品档案、阅读会话与自动标记取消记忆。
    include_str!("../migrations/repo/0023_work_profiles.sql"),
    // 文件收藏表（file_favorites）：与评分/标记/标签正交的收藏集合。
    include_str!("../migrations/repo/0024_file_favorites.sql"),
    // 高频查询复合索引（只增不改表结构、不动存量数据）。
    include_str!("../migrations/repo/0025_perf_indexes.sql"),
];

/// `repo_meta` 里「某源派生参数版本」的键名前缀。
///
/// 存在 `repo_meta`（每源一行）而不是 `files` 的新列上：它是**扫描状态**，不是文件的属性，
/// 也不该被当成业务事实同步到别处。`repo_meta` 本来就有 `key/value` 两列，零迁移成本。
const DERIVATION_VERSION_KEY_PREFIX: &str = "derivation_version:";

fn derivation_version_key(source_id: &str) -> String {
    format!("{DERIVATION_VERSION_KEY_PREFIX}{source_id}")
}

/// `repo_meta` 里「某源上次全量校验时刻」的键名前缀。
///
/// 值存 **epoch 毫秒**（不是 `now_iso()` 那套 RFC 3339 文本）：它唯一的用途是算「距今过了
/// 多久」，从不显示、也不与其它时间列比较排序——D214 约束的是那些被抓出来展示 / 排序的
/// 时间列，把毫秒整数塞进去只会多一次解析。与派生版本同理放在 `repo_meta`（零迁移）。
const VERIFY_CHECKPOINT_KEY_PREFIX: &str = "verify_checkpoint:";

fn verify_checkpoint_key(source_id: &str) -> String {
    format!("{VERIFY_CHECKPOINT_KEY_PREFIX}{source_id}")
}

/// `repo_meta` 里「本库索引行的数据格式版本」的键名（D256）。
///
/// 与 `derivation_version` 的区别是**作用域**：派生版本按**源**记（源 A 重算过
/// 不代表源 B 的磁盘产物出自当前参数），而数据格式是**整库**属性——一次归一
/// 会把全库的行一起改写，没有"这个源是新格式、那个源是旧格式"这种中间态。
const DATA_FORMAT_VERSION_KEY: &str = "data_format_version";

/// 仓库库句柄。
pub struct RepoDb {
    conn: hp_db::Db,
}

impl RepoDb {
    /// 内部连接访问器（供 `source_repo` / `file_repo` 等仓储扩展方法使用）。
    pub(crate) fn conn(&self) -> &Connection {
        self.conn.as_conn()
    }

    /// 在指定路径创建新仓库库；路径已存在则报错（不覆盖）。
    pub fn create(path: impl AsRef<Path>, name: &str) -> HpResult<Self> {
        require_nonempty(name, "仓库名")?;
        let path = path.as_ref();
        if path.exists() {
            return Err(HpError::AlreadyExists(format!(
                "仓库库文件已存在: {}",
                path.display()
            )));
        }
        let db = Self::open_inner(path)?;
        db.set_meta("name", name)?;
        db.set_meta("created_at", &now_iso())?;
        Ok(db)
    }

    /// 打开已有仓库库；不存在则报错。
    pub fn open(path: impl AsRef<Path>) -> HpResult<Self> {
        let path = path.as_ref();
        if !path.exists() {
            return Err(HpError::NotFound(format!(
                "仓库库文件不存在: {}",
                path.display()
            )));
        }
        Self::open_inner(path)
    }

    /// 以只读方式打开已有仓库库（供 WAL 只读连接池使用；不跑迁移、不写 `repo_meta`）。
    pub fn open_readonly(path: impl AsRef<Path>) -> HpResult<Self> {
        let path = path.as_ref();
        if !path.exists() {
            return Err(HpError::NotFound(format!(
                "仓库库文件不存在: {}",
                path.display()
            )));
        }
        let conn = hp_db::Db::open_repo_readonly(path, "以只读方式打开仓库库")?;
        Ok(Self { conn })
    }

    /// 主动收缩 SQLite 页缓存内存（切库、大查询/扫描结束或闲置时调用）。
    pub fn shrink_memory(&self) {
        self.conn.shrink_memory();
    }

    /// 触发 SQLite `PRAGMA optimize` 更新查询统计。
    pub fn optimize(&self) {
        self.conn.optimize();
    }

    fn open_inner(path: &Path) -> HpResult<Self> {
        // 扫描线程持有**独立连接**（不占用主连接的锁以免整个 UI 被长扫描堵住），
        // 因此同一仓库库可能存在两个连接；给写冲突留出等待窗口，避免直接 SQLITE_BUSY。
        // WAL / synchronous / busy_timeout / 外键 / 低内存缓存由 `PragmaSet::REPO` 一处声明（hp-db，D185）。
        let mut conn = hp_db::Db::open(path, hp_db::PragmaSet::REPO, "打开仓库库")?;
        conn.apply_migrations(REPO_MIGRATIONS)?;
        // 打开即把低版本蓝图文档一次性迁移到当前版本并回写（RFC 0007 / D52）。
        // 仅在确有低版本行时才开启写事务，避免 `source_watch::flush` / 定时巡检产生无谓 WAL 写入。
        let needs_bp_migrate: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM blueprints WHERE schema_version < ?1)",
                params![hp_core::blueprint::BLUEPRINT_SCHEMA_VERSION],
                |row| row.get::<_, i64>(0),
            )
            .map(|n| n != 0)
            .unwrap_or(true);
        if needs_bp_migrate {
            crate::blueprint_repo::migrate_blueprint_documents(conn.as_conn_mut())?;
        }
        let db = Self { conn };
        db.sync_schema_version_meta()?;
        Ok(db)
    }

    /// 以 `PRAGMA user_version` 为准回写 `repo_meta.schema_version` 镜像键。
    ///
    /// 仅在镜像值缺失或与权威值不一致时写入，避免每次只读巡检/监听开库产生 WAL 写事务。
    fn sync_schema_version_meta(&self) -> HpResult<()> {
        let version = self.schema_version()?.to_string();
        if self.meta("schema_version")?.as_deref() == Some(version.as_str()) {
            return Ok(());
        }
        self.set_meta("schema_version", &version)
    }

    /// 当前 schema 版本。
    pub fn schema_version(&self) -> HpResult<i64> {
        self.conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|e| store_err("读取 schema 版本", e))
    }

    /// 读取仓库元信息；不存在返回 None。
    pub fn meta(&self, key: &str) -> HpResult<Option<String>> {
        let value = self
            .conn
            .query_row(
                "SELECT value FROM repo_meta WHERE key = ?1",
                params![key],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_err("读取仓库元信息", e))?;
        Ok(value)
    }

    /// 更新仓库元信息中的仓库名（仓库库侧与全局注册表保持一致）。
    pub fn set_repo_name(&mut self, name: &str) -> HpResult<()> {
        require_nonempty(name, "仓库名")?;
        self.set_meta("name", name)
    }

    fn set_meta(&self, key: &str, value: &str) -> HpResult<()> {
        self.conn
            .execute(
                "INSERT INTO repo_meta (key, value) VALUES (?1, ?2)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )
            .map_err(|e| store_err("写入仓库元信息", e))?;
        Ok(())
    }

    /// 开始一个**写批次**（扫描期按块包事务，`docs/issues/0018` 第 43 轮）。
    ///
    /// 扫描的写库路径是"一行文件 → `files` upsert + 逐标记 insert + 可选 color_ref"，
    /// 旧实现每条语句各自自动提交：WAL 下每次提交都要写 WAL 帧并推进头，5 万文件就是
    /// 十几万次提交。包进一个事务后，提交次数从"每文件"降到"每块"。
    ///
    /// 用 `BEGIN IMMEDIATE` 而不是默认的 deferred：扫描线程持有**独立连接**
    /// （见 [`RepoDb::open_inner`] 的注释），立刻拿写锁可以让"主连接正在写"的冲突
    /// 在事务开始时由 `busy_timeout` 等待，而不是在事务中途升级锁时失败。
    ///
    /// 提交/回滚见 [`Self::commit_write_batch`] / [`Self::rollback_write_batch`]；
    /// 三者的调用必须成对，本类型不做嵌套事务（SQLite 也不支持嵌套 `BEGIN`）。
    pub fn begin_write_batch(&mut self) -> HpResult<()> {
        self.conn
            .execute_batch("BEGIN IMMEDIATE")
            .map_err(|e| store_err("开始写批次", e))
    }

    /// 提交写批次。
    pub fn commit_write_batch(&mut self) -> HpResult<()> {
        self.conn
            .execute_batch("COMMIT")
            .map_err(|e| store_err("提交写批次", e))
    }

    /// 回滚写批次（出错路径用；与 `begin` 成对，没开会话时报错由调用方忽略）。
    pub fn rollback_write_batch(&mut self) -> HpResult<()> {
        self.conn
            .execute_batch("ROLLBACK")
            .map_err(|e| store_err("回滚写批次", e))
    }

    /// 读某个源的「派生数据参数版本」。
    ///
    /// 值记录该源**上一轮完整重算时**用的派生参数（缩略图档位、WebP 质量、dHash 算法…）。
    /// 扫描用它判断「磁盘上那些缩略图 / dHash 能不能直接复用」：与当前版本不等就不复用，
    /// 退回逐张解码重算。没有这一行（老库、刚升级、从没扫全过）同样视为「不知道」，一律不复用。
    ///
    /// **按源分开记**：一个仓库可以挂多个源，源 A 扫全了不代表源 B 的派生也出自当前参数；
    /// 共用一行会让源 B 的旧缩略图被误判成「可以复用」。
    pub fn derivation_version(&self, source_id: &str) -> HpResult<Option<i64>> {
        let raw = self.meta(&derivation_version_key(source_id))?;
        Ok(raw.and_then(|value| value.trim().parse::<i64>().ok()))
    }

    /// 记录某个源的派生数据参数版本（由扫描在**确认每一行都重算过**之后写入）。
    pub fn set_derivation_version(&mut self, source_id: &str, version: i64) -> HpResult<()> {
        self.set_meta(&derivation_version_key(source_id), &version.to_string())
    }

    /// 读本库索引行的**数据格式版本**；没有记录返回 `None`（老库、新库都一样）。
    ///
    /// 由启动检查（`hp_scanner::check::format`）在**归一之后**盖章。没有这一行就意味着
    /// "不知道这些行是什么形状"，下一轮启动会从头收敛一次——代价是几秒，
    /// 比"假定它是新格式"安全得多。
    pub fn data_format_version(&self) -> HpResult<Option<i64>> {
        let raw = self.meta(DATA_FORMAT_VERSION_KEY)?;
        Ok(raw.and_then(|value| value.trim().parse::<i64>().ok()))
    }

    /// 记录本库索引行的数据格式版本（启动检查在归一完成后调用）。
    pub fn set_data_format_version(&mut self, version: i64) -> HpResult<()> {
        self.set_meta(DATA_FORMAT_VERSION_KEY, &version.to_string())
    }

    /// 读某个源**上一次成功完成全量校验**的时刻（epoch 毫秒）；没有记录返回 `None`。
    ///
    /// 监听（`source_watch`）只覆盖「文件改动的瞬间」——程序没运行时改的、通知丢了的那部分，
    /// 索引里就一直停在旧状态。D9 写的「定期全量校验兜底」就是补这个洞：调度器按这个时刻
    /// 判断某个源该不该再全量核一遍。
    ///
    /// 按源分开记，理由与派生版本相同：一个仓库可以挂多个源，核过 A 不代表 B 也核过。
    pub fn verify_checkpoint(&self, source_id: &str) -> HpResult<Option<i64>> {
        let raw = self.meta(&verify_checkpoint_key(source_id))?;
        Ok(raw.and_then(|value| value.trim().parse::<i64>().ok()))
    }

    /// 记录某个源刚完成一次**未被取消**的全量校验（epoch 毫秒）。
    pub fn set_verify_checkpoint(&mut self, source_id: &str, at_millis: i64) -> HpResult<()> {
        self.set_meta(&verify_checkpoint_key(source_id), &at_millis.to_string())
    }

    /// 关闭仓库库：WAL 检查点后释放连接。
    pub fn close(self) -> HpResult<()> {
        self.conn.checkpoint_close("关闭仓库库检查点")
    }
}

impl std::fmt::Debug for RepoDb {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("RepoDb").finish_non_exhaustive()
    }
}

#[allow(unused)]
fn _assert_send() {
    fn assert_send<T: Send>() {}
    assert_send::<RepoDb>();
}
