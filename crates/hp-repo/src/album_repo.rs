//! 相册仓储（RFC 0002 / database-schema.md 第 4.6 节）。
//!
//! 覆盖 `albums` / `album_member` / `album_sync_rule` / `album_sync_state` 与
//! `ops_history` 的基础读写；同步规则求值等业务逻辑在 `hp-album`。

use hp_core::{
    AddedBy, Album, AlbumId, AlbumKind, AlbumMediaType, AlbumMember, AlbumSyncRule, AlbumSyncState,
    FileId, FileIndexRow, HpError, HpResult, RepoId, SourceId, SyncMode,
};
use rusqlite::{OptionalExtension, Row, params};

use crate::file_repo::{FILE_COLUMN_COUNT, FILE_COLUMNS_F, row_to_file};
use crate::repo_db::RepoDb;
use crate::source_exclusion_repo::EXCLUDED_PATH_PREDICATE;
use hp_db::{now_iso, require_nonempty, store_err};

/// `album.members` 单页上限（与 `file.query` 的 `FILE_QUERY_MAX_LIMIT` 同量级）。
pub const ALBUM_MEMBERS_MAX_LIMIT: i64 = 1000;

/// 相册**子树**的递归 CTE（D244）：相册自身的成员 + 全部后代相册的成员。
///
/// 参数 `?1` = 起始相册 id。两段 CTE 各自负责一件事：
///
/// - `album_subtree`：沿 `parent_album_id` 向下收全部后代（`UNION` 去重，脏数据里的环
///   也会自然终止）；
/// - `subtree_member`：把子树里各相册的成员按 `file_id` **合并去重**，`added_at` 取
///   最早的那次加入，并带出**它真正所属的相册 id**（D246）。同一个文件同时属于父相册
///   与子相册时只能出现一次——否则分页会重复返回、计数会偏大；而 `album_id` 让界面
///   分得清"这条是相册自己的"与"这条来自子相册"，子树分区因此不会把相册自己那一层
///   画成一张卡片（缺陷 0053）。
///
/// **为什么成员查询要按子树聚合**：相册树是"父相册 = 一组相册"的容器（D128/D130），
/// 用户把一个相册拖进另一个相册之后，父相册应当列出子相册里的对象——否则"拖进去"在
/// 数字上什么都看不见（记录成员不动、父相册计数不涨），那正是缺陷 0051。
/// 递归深度不做额外上限：`albums` 的父子关系由 `album.move` 的禁环校验守住，
/// 这里再用 `UNION`（而不是 `UNION ALL`）兜一层，脏数据也不会让查询发散。
const ALBUM_SUBTREE_CTE: &str = "WITH RECURSIVE album_subtree(album_id) AS (
        SELECT ?1
        UNION
        SELECT child.id FROM albums child
            JOIN album_subtree parent ON child.parent_album_id = parent.album_id
    ),
    subtree_member(file_id, album_id, added_at) AS (
        SELECT file_id, album_id, added_at FROM (
            SELECT m.file_id, m.album_id, m.added_at,
                   ROW_NUMBER() OVER (
                       PARTITION BY m.file_id ORDER BY m.added_at, m.album_id
                   ) AS rn
            FROM album_member m
            JOIN album_subtree s ON s.album_id = m.album_id
        ) WHERE rn = 1
    )";

/// **只含相册自身**成员的同构 CTE（D246）：子树版本把后代相册的成员也并进来，而界面在
/// **相册根**那一层需要分开两拨——`age fx` 自己的文件与它的子相册（`mrito`、`鬼针草`）
/// 的文件是**平行**的，不是嵌套的。两者共用同一个 `subtree_member` 列形状（`file_id` /
/// `album_id` / `added_at`），调用方只切 CTE，不改后面的 SQL。
const ALBUM_OWN_MEMBER_CTE: &str = "WITH subtree_member(file_id, album_id, added_at) AS (
        SELECT file_id, album_id, added_at FROM album_member WHERE album_id = ?1
    )";

/// 一页**带归属**的相册成员：`(文件行, 该成员真正所属的相册 id)`。
///
/// 单独命名而不是把元组写在返回类型里（D246）：`clippy::type_complexity` 会拦下嵌套
/// 泛型；而调用方也确实应该看见"这一列是归属"这个语义，而不是一个匿名字符串。
pub type AlbumMemberOwner = (FileIndexRow, String);

/// 相册成员的键集游标：指向排序键 `(added_at, file_id)` 上**最后一个已返回行**。
///
/// 对外是**不透明字符串**（[`AlbumMemberCursor::encode`] / [`AlbumMemberCursor::decode`]）：
/// 契约只承诺"原样回传即可续页"。编码与 `FileQueryCursor` 同款
/// （先写长度再写值，因此值里出现分隔符也不歧义）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AlbumMemberCursor {
    pub added_at: String,
    pub file_id: String,
}

/// 游标字段分隔符（U+001F，单元分隔符），与 `FileQueryCursor` 同款。
const CURSOR_SEP: char = '\u{1f}';

impl AlbumMemberCursor {
    fn is_empty(&self) -> bool {
        self.added_at.is_empty() && self.file_id.is_empty()
    }

    /// 编码为可回传的游标字符串。
    pub fn encode(&self) -> String {
        format!(
            "{}{CURSOR_SEP}{}{CURSOR_SEP}{}",
            self.added_at.len(),
            self.added_at,
            self.file_id
        )
    }

    /// 解析调用方回传的游标（非法即 `validation`，**不静默从头开始**）。
    pub fn decode(raw: &str) -> HpResult<Self> {
        let invalid = || {
            HpError::InvalidArgument("游标格式非法（应由上次响应的 nextCursor 原样回传）".into())
        };
        let Some(sep) = raw.find(CURSOR_SEP) else {
            return Err(invalid());
        };
        let len: usize = raw[..sep].parse().map_err(|_| invalid())?;
        let rest = &raw[sep + CURSOR_SEP.len_utf8()..];
        if rest.len() < len {
            return Err(invalid());
        }
        let added_at = rest[..len].to_string();
        let tail = &rest[len..];
        let file_id = tail.strip_prefix(CURSOR_SEP).ok_or_else(invalid)?;
        if added_at.is_empty() || file_id.is_empty() {
            return Err(invalid());
        }
        Ok(Self {
            added_at,
            file_id: file_id.to_string(),
        })
    }
}

/// `albums` 表列清单（与迁移 0001 顺序一致；`0012` 追加的两列在 `media_type` 之后，
/// `0013` 追加的 `sort_order` 在末尾，D128 / D132）。
const ALBUM_COLUMNS: &str = "id, repo_id, parent_album_id, name, kind, media_type, \
     sync_root_album_id, sync_dir_path, sort_order, created_at, updated_at";

/// 某媒体源在**单个相册**中的成员关系统计（卸载影响评估与清理用）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlbumSourceMembers {
    pub album_id: String,
    pub album_name: String,
    /// 该相册中属于该媒体源的成员关系条数。
    pub members: i64,
}

impl RepoDb {
    /// 创建相册；返回写入的 `Album`。
    pub fn create_album(
        &mut self,
        repo_id: &str,
        name: &str,
        kind: AlbumKind,
        media_type: Option<AlbumMediaType>,
        parent_album_id: Option<&str>,
    ) -> HpResult<Album> {
        require_nonempty(repo_id, "仓库 ID")?;
        require_nonempty(name, "相册名")?;

        let now = now_iso();
        // 新相册排在同级末尾（D132）：取当前同级最大序号 + 1。
        let sort_order = self.next_album_sort_order(repo_id, parent_album_id)?;
        let album = Album {
            id: AlbumId::generate(),
            repo_id: RepoId::from_raw(repo_id),
            parent_album_id: parent_album_id.map(AlbumId::from_raw),
            name: name.to_string(),
            kind,
            media_type,
            // 新建相册默认不是源镜像相册；同步根由 `set_album_sync_mirror` 回指自身（D128）。
            sync_root_album_id: None,
            sync_dir_path: None,
            sort_order,
            created_at: now.clone(),
            updated_at: now,
        };

        self.conn()
            .execute(
                "INSERT INTO albums (id, repo_id, parent_album_id, name, kind, media_type, sort_order, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    album.id.as_str(),
                    album.repo_id.as_str(),
                    album.parent_album_id.as_ref().map(|p| p.as_str()),
                    album.name,
                    album.kind.as_str(),
                    album.media_type.map(|m| m.as_str()),
                    album.sort_order,
                    album.created_at,
                    album.updated_at,
                ],
            )
            .map_err(|e| store_err("创建相册", e))?;

        Ok(album)
    }

    /// 同级下一个可用序号（当前最大 + 1；无兄弟时为 0）。
    fn next_album_sort_order(&self, repo_id: &str, parent_album_id: Option<&str>) -> HpResult<i64> {
        let max: Option<i64> = self
            .conn()
            .query_row(
                "SELECT MAX(sort_order) FROM albums
                 WHERE repo_id = ?1 AND parent_album_id IS ?2",
                params![repo_id, parent_album_id],
                |row| row.get(0),
            )
            .map_err(|e| store_err("查询相册排序位", e))?;
        Ok(max.map_or(0, |m| m + 1))
    }

    /// 按 ID 查询相册；不存在返回 `None`。
    pub fn get_album(&self, album_id: &str) -> HpResult<Option<Album>> {
        self.conn()
            .query_row(
                &format!("SELECT {ALBUM_COLUMNS} FROM albums WHERE id = ?1"),
                params![album_id],
                row_to_album,
            )
            .optional()
            .map_err(|e| store_err("查询相册", e))
    }

    /// 列出仓库下全部相册（按同级顺序升序，同序按创建时间兜底；D132）。
    pub fn list_albums(&self, repo_id: &str) -> HpResult<Vec<Album>> {
        let mut stmt = self
            .conn()
            .prepare(&format!(
                "SELECT {ALBUM_COLUMNS} FROM albums WHERE repo_id = ?1
                 ORDER BY sort_order, created_at"
            ))
            .map_err(|e| store_err("查询相册列表", e))?;
        let rows = stmt
            .query_map(params![repo_id], row_to_album)
            .map_err(|e| store_err("读取相册列表", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析相册列表", e))?;
        Ok(rows)
    }

    /// 修改相册媒体属性（`None` 表示继承父相册），并刷新 `updated_at`。
    pub fn update_album_media_type(
        &mut self,
        album_id: &str,
        media_type: Option<AlbumMediaType>,
    ) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        let n = self
            .conn()
            .execute(
                "UPDATE albums SET media_type = ?2, updated_at = ?3 WHERE id = ?1",
                params![album_id, media_type.map(|m| m.as_str()), now_iso()],
            )
            .map_err(|e| store_err("修改相册媒体属性", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!("相册不存在: {album_id}")));
        }
        Ok(())
    }

    /// 重命名相册，并刷新 `updated_at`。
    pub fn update_album_name(&mut self, album_id: &str, name: &str) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        require_nonempty(name, "相册名")?;
        let n = self
            .conn()
            .execute(
                "UPDATE albums SET name = ?2, updated_at = ?3 WHERE id = ?1",
                params![album_id, name, now_iso()],
            )
            .map_err(|e| store_err("重命名相册", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!("相册不存在: {album_id}")));
        }
        Ok(())
    }

    /// 改挂父相册（`None` 表示移到顶层），并刷新 `updated_at`（D128 拖拽移动）。
    ///
    /// 环检测不在此层做（仓储只负责写），由 `hp-album` 在移动前拒绝自包含与互相包含。
    pub fn update_album_parent(
        &mut self,
        album_id: &str,
        parent_album_id: Option<&str>,
    ) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        let n = self
            .conn()
            .execute(
                "UPDATE albums SET parent_album_id = ?2, updated_at = ?3 WHERE id = ?1",
                params![album_id, parent_album_id, now_iso()],
            )
            .map_err(|e| store_err("移动相册", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!("相册不存在: {album_id}")));
        }
        Ok(())
    }

    /// 修改相册类型（取消同步时把跟随源型降级为固定型），并刷新 `updated_at`。
    pub fn update_album_kind(&mut self, album_id: &str, kind: AlbumKind) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        let n = self
            .conn()
            .execute(
                "UPDATE albums SET kind = ?2, updated_at = ?3 WHERE id = ?1",
                params![album_id, kind.as_str(), now_iso()],
            )
            .map_err(|e| store_err("修改相册类型", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!("相册不存在: {album_id}")));
        }
        Ok(())
    }

    /// 登记/解除同步镜像身份：`(sync_root_album_id, sync_dir_path)` 同时为 `None` 即解除（D128）。
    pub fn set_album_sync_mirror(
        &mut self,
        album_id: &str,
        sync_root_album_id: Option<&str>,
        sync_dir_path: Option<&str>,
    ) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        let n = self
            .conn()
            .execute(
                "UPDATE albums SET sync_root_album_id = ?2, sync_dir_path = ?3, updated_at = ?4
                 WHERE id = ?1",
                params![album_id, sync_root_album_id, sync_dir_path, now_iso()],
            )
            .map_err(|e| store_err("登记同步镜像相册", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!("相册不存在: {album_id}")));
        }
        Ok(())
    }

    /// 列出直接子相册（按同级顺序升序，同序按创建时间兜底；D132）。
    pub fn list_child_albums(&self, parent_album_id: &str) -> HpResult<Vec<Album>> {
        let mut stmt = self
            .conn()
            .prepare(&format!(
                "SELECT {ALBUM_COLUMNS} FROM albums WHERE parent_album_id = ?1
                 ORDER BY sort_order, created_at"
            ))
            .map_err(|e| store_err("查询子相册列表", e))?;
        let rows = stmt
            .query_map(params![parent_album_id], row_to_album)
            .map_err(|e| store_err("读取子相册列表", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析子相册列表", e))?;
        Ok(rows)
    }

    /// 按给定顺序重写**同一父级**下全部相册的 `sort_order`（0 起递增，D132）。
    ///
    /// `ordered_ids` 必须是该父级的完整兄弟列表（调用方负责把被移动的相册插到目标位置）；
    /// 本方法只按数组下标写序号，不校验成员完整性——遗漏的兄弟会保留旧序号，
    /// 读侧仍有 `created_at` 兜底，不会丢行。
    pub fn reorder_albums(
        &mut self,
        repo_id: &str,
        parent_album_id: Option<&str>,
        ordered_ids: &[String],
    ) -> HpResult<()> {
        require_nonempty(repo_id, "仓库 ID")?;
        let now = now_iso();
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启相册排序事务", e))?;
        for (index, album_id) in ordered_ids.iter().enumerate() {
            require_nonempty(album_id, "相册 ID")?;
            tx.execute(
                "UPDATE albums SET sort_order = ?2, updated_at = ?3
                 WHERE id = ?1 AND repo_id = ?4 AND parent_album_id IS ?5",
                params![album_id, index as i64, now, repo_id, parent_album_id],
            )
            .map_err(|e| store_err("写入相册排序位", e))?;
        }
        tx.commit().map_err(|e| store_err("提交相册排序事务", e))?;
        Ok(())
    }

    /// 按 `(同步根, 源目录)` 查镜像子相册；不存在返回 `None`（D128 同步重建用）。
    pub fn find_sync_mirror_album(
        &self,
        sync_root_album_id: &str,
        sync_dir_path: &str,
    ) -> HpResult<Option<Album>> {
        self.conn()
            .query_row(
                &format!(
                    "SELECT {ALBUM_COLUMNS} FROM albums
                     WHERE sync_root_album_id = ?1 AND sync_dir_path = ?2"
                ),
                params![sync_root_album_id, sync_dir_path],
                row_to_album,
            )
            .optional()
            .map_err(|e| store_err("查询同步镜像相册", e))
    }

    /// 删除同步规则（取消同步用；不触碰成员关系，成员原地保留）。
    pub fn delete_sync_rule(&mut self, album_id: &str) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        self.conn()
            .execute(
                "DELETE FROM album_sync_rule WHERE album_id = ?1",
                params![album_id],
            )
            .map_err(|e| store_err("删除同步规则", e))?;
        Ok(())
    }

    /// 删除同步状态（取消同步用）。
    pub fn delete_sync_state(&mut self, album_id: &str) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        self.conn()
            .execute(
                "DELETE FROM album_sync_state WHERE album_id = ?1",
                params![album_id],
            )
            .map_err(|e| store_err("删除同步状态", e))?;
        Ok(())
    }

    /// 记录"用户手动从同步相册移除了该文件"（D128：下次同步不得把它加回来）。
    pub fn add_album_sync_exclusion(&mut self, album_id: &str, file_id: &str) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        require_nonempty(file_id, "文件 ID")?;
        self.conn()
            .execute(
                "INSERT OR IGNORE INTO album_sync_exclusion (album_id, file_id, excluded_at)
                 VALUES (?1, ?2, ?3)",
                params![album_id, file_id, now_iso()],
            )
            .map_err(|e| store_err("记录同步排除", e))?;
        Ok(())
    }

    /// 清除排除留痕（用户手动把文件加回相册时调用）。
    pub fn remove_album_sync_exclusion(&mut self, album_id: &str, file_id: &str) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        self.conn()
            .execute(
                "DELETE FROM album_sync_exclusion WHERE album_id = ?1 AND file_id = ?2",
                params![album_id, file_id],
            )
            .map_err(|e| store_err("清除同步排除", e))?;
        Ok(())
    }

    /// 列出同步排除留痕中的文件 ID。
    pub fn list_album_sync_exclusions(&self, album_id: &str) -> HpResult<Vec<String>> {
        let mut stmt = self
            .conn()
            .prepare("SELECT file_id FROM album_sync_exclusion WHERE album_id = ?1")
            .map_err(|e| store_err("查询同步排除列表", e))?;
        let rows = stmt
            .query_map(params![album_id], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取同步排除列表", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析同步排除列表", e))?;
        Ok(rows)
    }

    /// 删除相册及其成员关系、同步规则、同步状态、同步排除留痕（外键无级联，需手动清理）。
    pub fn delete_album(&mut self, album_id: &str) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启相册删除事务", e))?;
        for table in [
            "album_member",
            "album_sync_rule",
            "album_sync_state",
            "album_sync_exclusion",
        ] {
            tx.execute(
                &format!("DELETE FROM {table} WHERE album_id = ?1"),
                params![album_id],
            )
            .map_err(|e| store_err("删除相册关联数据", e))?;
        }
        let n = tx
            .execute("DELETE FROM albums WHERE id = ?1", params![album_id])
            .map_err(|e| store_err("删除相册", e))?;
        tx.commit().map_err(|e| store_err("提交相册删除事务", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!("相册不存在: {album_id}")));
        }
        Ok(())
    }

    /// 加入相册成员（已存在则忽略）。
    pub fn add_album_member(
        &mut self,
        album_id: &str,
        file_id: &str,
        added_by: AddedBy,
        pinned: bool,
    ) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        require_nonempty(file_id, "文件 ID")?;
        self.conn()
            .execute(
                "INSERT OR IGNORE INTO album_member (album_id, file_id, added_at, added_by, pinned)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    album_id,
                    file_id,
                    now_iso(),
                    added_by.as_str(),
                    pinned as i64
                ],
            )
            .map_err(|e| store_err("加入相册成员", e))?;
        Ok(())
    }

    /// 批量移除相册成员；返回实际移除数量。
    pub fn remove_album_members(&mut self, album_id: &str, file_ids: &[String]) -> HpResult<u64> {
        require_nonempty(album_id, "相册 ID")?;
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启成员移除事务", e))?;
        let mut removed = 0u64;
        for file_id in file_ids {
            let n = tx
                .execute(
                    "DELETE FROM album_member WHERE album_id = ?1 AND file_id = ?2",
                    params![album_id, file_id],
                )
                .map_err(|e| store_err("移除相册成员", e))?;
            removed += n as u64;
        }
        tx.commit().map_err(|e| store_err("提交成员移除事务", e))?;
        Ok(removed)
    }

    /// 列出相册全部成员。
    ///
    /// **不要用它做界面取数**：它没有上限，5 万成员的相册会一次性读进内存
    /// （`docs/issues/0018`）。界面走 [`RepoDb::query_album_members_page`]。
    /// 保留它是因为同步规则求值（`hp-album` 的 `sync`）确实需要全量成员。
    pub fn list_album_members(&self, album_id: &str) -> HpResult<Vec<AlbumMember>> {
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT album_id, file_id, added_at, added_by, pinned
                 FROM album_member WHERE album_id = ?1 ORDER BY added_at",
            )
            .map_err(|e| store_err("查询相册成员列表", e))?;
        let rows = stmt
            .query_map(params![album_id], row_to_member)
            .map_err(|e| store_err("读取相册成员列表", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析相册成员列表", e))?;
        Ok(rows)
    }

    /// **分页**查询相册可见成员（`docs/issues/0018`）。
    ///
    /// 与 `hp-album` 的 `visible_members` 语义一致（媒体属性过滤 + 离线源排除），
    /// 只是把过滤下推到 SQL、并加上键集游标分页，避免把整本相册读进内存——
    /// 5 万成员的相册原本会一次性返回全部行。
    ///
    /// **排序键取 `(added_at, file_id)`**：`added_at` 可能同值（同一批加入），
    /// 因此必须带上 `file_id` 才构成全序，否则翻页会漏项或重复
    /// （与 D78 的 `file.query` 游标同一个理由）。
    ///
    /// 媒体类型过滤用**布尔标志**而不是动态 `IN (?,?,?)`：占位符个数固定，
    /// SQL 是静态串，既好读也不会因为拼串出错（五档类型至多一次全命中）。
    ///
    /// **2026-12-08（D262）：三档 → 五档。** 相册属性新增 `document`（文本类 + PDF）
    /// 与 `program` 两档，因此这里多两个形参。布尔个数与
    /// `AlbumMediaType::member_flags()` 的返回元组逐一对应——**两处必须同口径**，
    /// 否则就是"有成员但看不见"（属性放行、分页列不出）。
    ///
    /// `allow(clippy::too_many_arguments)`：五个布尔是**故意的**——它们让 SQL 保持静态
    /// （占位符个数固定、游标参数编号不会随筛选集合浮动）。改成一个 `[bool; 5]`
    /// 或位标志会让调用点失去"名字对应哪个媒体档"的可读性，而这里的正确性恰恰
    /// 依赖"哪一个布尔对应哪一档"（两套实现漂移就是"有成员但看不见"）。
    #[allow(clippy::too_many_arguments)]
    pub fn query_album_members_page(
        &self,
        album_id: &str,
        want_image: bool,
        want_video: bool,
        want_audio: bool,
        want_document: bool,
        want_program: bool,
        cursor: Option<&AlbumMemberCursor>,
        limit: i64,
    ) -> HpResult<(Vec<FileIndexRow>, Option<AlbumMemberCursor>)> {
        let (rows, next) = self.query_album_members_page_with_owner(
            album_id,
            want_image,
            want_video,
            want_audio,
            want_document,
            want_program,
            cursor,
            limit,
            true,
        )?;
        Ok((rows.into_iter().map(|(file, _)| file).collect(), next))
    }

    /// [`Self::query_album_members_page`] 的**带归属**版本（D246）。
    ///
    /// 多返回一列"这条成员**真正**挂在哪个相册上"：整棵子树聚合之后，界面需要把
    /// "相册自己的文件"与"来自子相册的文件"分开——它们**平行**，不是嵌套（用户口径：
    /// 相册 a 挂到 b 下之后，a 与 b 的文件是平行的两拨，b 自己那一层不该因此消失）。
    ///
    /// `nested = false` 时只查相册**自身**的成员（`ALBUM_OWN_MEMBER_CTE`），用于"只看本层"。
    #[allow(clippy::too_many_arguments)]
    pub fn query_album_members_page_with_owner(
        &self,
        album_id: &str,
        want_image: bool,
        want_video: bool,
        want_audio: bool,
        want_document: bool,
        want_program: bool,
        cursor: Option<&AlbumMemberCursor>,
        limit: i64,
        nested: bool,
    ) -> HpResult<(Vec<AlbumMemberOwner>, Option<AlbumMemberCursor>)> {
        require_nonempty(album_id, "相册 ID")?;
        let album = self
            .get_album(album_id)?
            .ok_or_else(|| HpError::NotFound(format!("相册不存在: {album_id}")))?;
        let limit = limit.clamp(1, ALBUM_MEMBERS_MAX_LIMIT);
        let cur = cursor.cloned().unwrap_or_default();
        let has_cursor = i64::from(!cur.is_empty());

        // 静态 SQL：列清单用 `FILE_COLUMNS_F`，末尾额外带回 `m.added_at` 供游标使用。
        //
        // **五组媒体判据必须与 `AlbumMediaType::contains` 逐项同口径**（D262）：
        // `document` = `media_type IN ('text','pdf')`（= `MediaType::is_book()`），
        // `program` = `media_type = 'program'`。写成 `'text','pdf'` 字面量而不是再拼
        // 什么动态条件：`media_type` 是裸 TEXT，五位取值的唯一真值在 `hp-core`，
        // 这里只做"SQL 侧的同口径翻译"，两边由 `hp-core` 的单测钉住。
        let sql = format!(
            "{subtree}
             SELECT {FILE_COLUMNS_F}, m.added_at, m.album_id
             FROM subtree_member m
             JOIN files f ON f.id = m.file_id
             JOIN sources s ON s.id = f.source_id
             WHERE s.repo_id = ?2
               AND s.mounted = 1
               AND f.missing_status = 0
               AND (   (?3 = 1 AND ?4 = 1 AND ?5 = 1 AND ?6 = 1 AND ?7 = 1)
                    OR (?3 = 1 AND f.media_type = 'image')
                    OR (?4 = 1 AND f.media_type = 'video')
                    OR (?5 = 1 AND f.media_type = 'audio')
                    OR (?6 = 1 AND f.media_type IN ('text', 'pdf'))
                    OR (?7 = 1 AND f.media_type = 'program'))
               AND (?8 = 0
                    OR m.added_at > ?9
                    OR (m.added_at = ?9 AND m.file_id > ?10))
               AND {excluded}
             ORDER BY m.added_at, m.file_id
             LIMIT ?11",
            // D246：`nested = false` 时只取相册**自身**的成员（相册根那一层要与子相册的
            // 文件分开——它们是平行的两拨，不是嵌套的）。
            subtree = if nested {
                ALBUM_SUBTREE_CTE
            } else {
                ALBUM_OWN_MEMBER_CTE
            },
            excluded = EXCLUDED_PATH_PREDICATE
        );

        let mut stmt = self
            .conn()
            .prepare(&sql)
            .map_err(|e| store_err("查询相册成员分页", e))?;
        let mut rows = stmt
            .query_map(
                params![
                    album_id,
                    album.repo_id.as_str(),
                    i64::from(want_image),
                    i64::from(want_video),
                    i64::from(want_audio),
                    i64::from(want_document),
                    i64::from(want_program),
                    has_cursor,
                    cur.added_at,
                    cur.file_id,
                    limit + 1
                ],
                |row| {
                    // 文件列占 0..N；最后一列是 `added_at`（游标），再前一列是成员归属
                    // 的相册 id（D246）。
                    Ok((
                        row_to_file(row)?,
                        row.get::<_, String>(FILE_COLUMN_COUNT)?,
                        row.get::<_, String>(FILE_COLUMN_COUNT + 1)?,
                    ))
                },
            )
            .map_err(|e| store_err("读取相册成员分页", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析相册成员分页", e))?;

        // 多取一行判断"还有没有下一页"，因此**不会**多返回一行。
        let has_more = rows.len() as i64 > limit;
        if has_more {
            rows.truncate(limit as usize);
        }
        let next_cursor = if has_more {
            rows.last().map(|(file, added_at, _)| AlbumMemberCursor {
                added_at: added_at.clone(),
                file_id: file.id.as_str().to_string(),
            })
        } else {
            None
        };
        Ok((
            rows.into_iter().map(|(f, _, owner)| (f, owner)).collect(),
            next_cursor,
        ))
    }

    /// 查询单个相册成员；不存在返回 `None`。
    pub fn get_album_member(&self, album_id: &str, file_id: &str) -> HpResult<Option<AlbumMember>> {
        self.conn()
            .query_row(
                "SELECT album_id, file_id, added_at, added_by, pinned
                 FROM album_member WHERE album_id = ?1 AND file_id = ?2",
                params![album_id, file_id],
                row_to_member,
            )
            .optional()
            .map_err(|e| store_err("查询相册成员", e))
    }

    /// 设置成员 pinned 标记（防止被跟随源同步移除）。
    pub fn set_member_pinned(
        &mut self,
        album_id: &str,
        file_id: &str,
        pinned: bool,
    ) -> HpResult<()> {
        require_nonempty(album_id, "相册 ID")?;
        require_nonempty(file_id, "文件 ID")?;
        let n = self
            .conn()
            .execute(
                "UPDATE album_member SET pinned = ?3 WHERE album_id = ?1 AND file_id = ?2",
                params![album_id, file_id, pinned as i64],
            )
            .map_err(|e| store_err("设置成员 pinned", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!(
                "相册成员不存在: {album_id}/{file_id}"
            )));
        }
        Ok(())
    }

    /// 统计相册成员数（**原始成员行数**，不做任何视图过滤）。
    ///
    /// 供存储层自检与测试使用；界面要显示"这个相册有几个可见对象"请用
    /// [`Self::count_visible_album_members`]——否则被排除子目录下的成员会被算进去，
    /// 列表数字与翻页出来的条数对不上。
    pub fn count_album_members(&self, album_id: &str) -> HpResult<i64> {
        self.conn()
            .query_row(
                "SELECT COUNT(*) FROM album_member WHERE album_id = ?1",
                params![album_id],
                |row| row.get(0),
            )
            .map_err(|e| store_err("统计相册成员数", e))
    }

    /// 统计相册**子树**中**可见**的成员数：与 [`Self::query_album_members_page_with_owner`]
    /// **逐项同口径**（相册自身 + 全部后代相册、按文件去重，离线源排除 + 被排除子目录排除 +
    /// 缺失行排除，D149 / D233 / D244）。
    ///
    /// ## 五个布尔是**必须**的（D-7 / D270 修正）
    ///
    /// 旧签名只吃 `album_id`，于是计数走的是"子树里所有可见成员行"，而分页还多一道
    /// **媒体属性**过滤——两处口径不同，界面就出现"列表 10 条、行尾写 0"。这不是理论上
    /// 的不一致，而是可达的：相册属性会被**继承**（`resolve_media_type` 让子相册跟着父相册走），
    /// 而成员是在属性还没变的时候加进去的；`set_media_type` 只在**设置那一刻**移除不匹配的
    /// 成员，继承关系改变时没人重跑那一步。此时计数把看不见的行一起数了。
    ///
    /// 形状与 [`Self::query_album_members_page`] 的五个形参**逐一对应**（顺序也一致），
    /// 调用方从同一个 [`hp_core::AlbumMediaType::member_flags`] 取，因此不存在
    /// "计数传了这一组、分页传了另一组"的可能。
    ///
    /// **原始成员行数**（不做任何视图过滤）请用 [`Self::count_album_members`]——它服务存储层
    /// 自检，与界面数字不是一回事。
    #[allow(clippy::too_many_arguments)]
    pub fn count_visible_album_members(
        &self,
        album_id: &str,
        want_image: bool,
        want_video: bool,
        want_audio: bool,
        want_document: bool,
        want_program: bool,
    ) -> HpResult<i64> {
        require_nonempty(album_id, "相册 ID")?;
        let album = self
            .get_album(album_id)?
            .ok_or_else(|| HpError::NotFound(format!("相册不存在: {album_id}")))?;
        // 判据与分页的 SQL **逐字同构**（只把 SELECT 列换成 COUNT(*)）：属性过滤五组、
        // 在线源、缺失位、排除前缀四处必须一字不差，否则"计数与列表打架"会再次出现。
        let sql = format!(
            "{subtree}
             SELECT COUNT(*)
             FROM subtree_member m
             JOIN files f ON f.id = m.file_id
             JOIN sources s ON s.id = f.source_id
             WHERE s.repo_id = ?2
               AND s.mounted = 1
               AND f.missing_status = 0
               AND (   (?3 = 1 AND ?4 = 1 AND ?5 = 1 AND ?6 = 1 AND ?7 = 1)
                    OR (?3 = 1 AND f.media_type = 'image')
                    OR (?4 = 1 AND f.media_type = 'video')
                    OR (?5 = 1 AND f.media_type = 'audio')
                    OR (?6 = 1 AND f.media_type IN ('text', 'pdf'))
                    OR (?7 = 1 AND f.media_type = 'program'))
               AND {excluded}",
            subtree = ALBUM_SUBTREE_CTE,
            excluded = EXCLUDED_PATH_PREDICATE
        );
        self.conn()
            .query_row(
                &sql,
                params![
                    album_id,
                    album.repo_id.as_str(),
                    i64::from(want_image),
                    i64::from(want_video),
                    i64::from(want_audio),
                    i64::from(want_document),
                    i64::from(want_program)
                ],
                |row| row.get(0),
            )
            .map_err(|e| store_err("统计相册可见成员数", e))
    }

    /// 列出包含某文件的全部相册 ID（源间复制继承成员关系用，RFC 0001）。
    pub fn list_album_ids_for_file(&self, file_id: &str) -> HpResult<Vec<String>> {
        let mut stmt = self
            .conn()
            .prepare("SELECT album_id FROM album_member WHERE file_id = ?1")
            .map_err(|e| store_err("查询文件所属相册", e))?;
        let rows = stmt
            .query_map(params![file_id], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取文件所属相册", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析文件所属相册", e))?;
        Ok(rows)
    }

    /// 列出某相册的成员**来自哪些媒体源**（相册点击时的可疑源判定用）。
    ///
    /// 按源 id **去重**：同一相册里同一源可能有成百上千个成员，但扫描只需对该源做一次。
    pub fn list_album_member_source_ids(&self, album_id: &str) -> HpResult<Vec<String>> {
        require_nonempty(album_id, "相册 ID")?;
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT DISTINCT f.source_id FROM album_member m
                 JOIN files f ON f.id = m.file_id
                 WHERE m.album_id = ?1",
            )
            .map_err(|e| store_err("查询相册成员来源", e))?;
        let rows = stmt
            .query_map(params![album_id], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取相册成员来源", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析相册成员来源", e))?;
        Ok(rows)
    }

    /// 某媒体源的文件总数。
    pub fn count_files_by_source(&self, source_id: &str) -> HpResult<i64> {
        self.conn()
            .query_row(
                "SELECT COUNT(*) FROM files WHERE source_id = ?1",
                params![source_id],
                |row| row.get(0),
            )
            .map_err(|e| store_err("统计媒体源文件数", e))
    }

    /// 列出"某媒体源的文件参与了哪些相册、各多少条成员关系"（卸载影响评估与清理都基于它）。
    ///
    /// 按相册名排序，便于界面稳定展示。
    pub fn list_album_source_members(&self, source_id: &str) -> HpResult<Vec<AlbumSourceMembers>> {
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT m.album_id, a.name, COUNT(*) AS members
                 FROM album_member m
                 JOIN files f ON f.id = m.file_id
                 JOIN albums a ON a.id = m.album_id
                 WHERE f.source_id = ?1
                 GROUP BY m.album_id, a.name
                 ORDER BY a.name",
            )
            .map_err(|e| store_err("查询相册关联成员", e))?;
        let rows = stmt
            .query_map(params![source_id], |row| {
                Ok(AlbumSourceMembers {
                    album_id: row.get(0)?,
                    album_name: row.get(1)?,
                    members: row.get(2)?,
                })
            })
            .map_err(|e| store_err("读取相册关联成员", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析相册关联成员", e))?;
        Ok(rows)
    }

    /// 删除**单个相册**中属于某媒体源的全部成员关系；返回删除行数。
    ///
    /// 这是不可恢复操作（卸载源时按相册逐个调用，便于上报进度）。
    pub fn remove_album_members_for_album_source(
        &mut self,
        album_id: &str,
        source_id: &str,
    ) -> HpResult<u64> {
        require_nonempty(album_id, "相册 ID")?;
        require_nonempty(source_id, "媒体源 ID")?;
        let n = self
            .conn()
            .execute(
                "DELETE FROM album_member
                 WHERE album_id = ?1
                   AND file_id IN (SELECT id FROM files WHERE source_id = ?2)",
                params![album_id, source_id],
            )
            .map_err(|e| store_err("清除相册成员", e))?;
        Ok(n as u64)
    }

    /// 查询跟随源同步规则；不存在返回 `None`。
    pub fn get_sync_rule(&self, album_id: &str) -> HpResult<Option<AlbumSyncRule>> {
        self.conn()
            .query_row(
                "SELECT album_id, source_id, include_subsources, media_type, filter_json, sync_mode, enabled
                 FROM album_sync_rule WHERE album_id = ?1",
                params![album_id],
                row_to_sync_rule,
            )
            .optional()
            .map_err(|e| store_err("查询同步规则", e))
    }

    /// 插入或更新跟随源同步规则。
    pub fn upsert_sync_rule(&mut self, rule: &AlbumSyncRule) -> HpResult<()> {
        self.conn()
            .execute(
                "INSERT INTO album_sync_rule
                     (album_id, source_id, include_subsources, media_type, filter_json, sync_mode, enabled)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(album_id) DO UPDATE SET
                     source_id = excluded.source_id,
                     include_subsources = excluded.include_subsources,
                     media_type = excluded.media_type,
                     filter_json = excluded.filter_json,
                     sync_mode = excluded.sync_mode,
                     enabled = excluded.enabled",
                params![
                    rule.album_id.as_str(),
                    rule.source_id.as_str(),
                    rule.include_subsources as i64,
                    rule.media_type.as_str(),
                    rule.filter_json,
                    rule.sync_mode.as_str(),
                    rule.enabled as i64,
                ],
            )
            .map_err(|e| store_err("写入同步规则", e))?;
        Ok(())
    }

    /// 查询跟随源同步状态；不存在返回 `None`。
    pub fn get_sync_state(&self, album_id: &str) -> HpResult<Option<AlbumSyncState>> {
        self.conn()
            .query_row(
                "SELECT album_id, source_id, last_synced_at, last_scan_cursor, status
                 FROM album_sync_state WHERE album_id = ?1",
                params![album_id],
                row_to_sync_state,
            )
            .optional()
            .map_err(|e| store_err("查询同步状态", e))
    }

    /// 插入或更新跟随源同步状态。
    pub fn upsert_sync_state(&mut self, state: &AlbumSyncState) -> HpResult<()> {
        self.conn()
            .execute(
                "INSERT INTO album_sync_state
                     (album_id, source_id, last_synced_at, last_scan_cursor, status)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(album_id) DO UPDATE SET
                     source_id = excluded.source_id,
                     last_synced_at = excluded.last_synced_at,
                     last_scan_cursor = excluded.last_scan_cursor,
                     status = excluded.status",
                params![
                    state.album_id.as_str(),
                    state.source_id.as_str(),
                    state.last_synced_at,
                    state.last_scan_cursor,
                    state.status,
                ],
            )
            .map_err(|e| store_err("写入同步状态", e))?;
        Ok(())
    }
}

fn row_to_album(row: &Row) -> rusqlite::Result<Album> {
    let id: String = row.get(0)?;
    let repo_id: String = row.get(1)?;
    let parent_album_id: Option<String> = row.get(2)?;
    let name: String = row.get(3)?;
    let kind: String = row.get(4)?;
    let media_type: Option<String> = row.get(5)?;
    let sync_root_album_id: Option<String> = row.get(6)?;
    let sync_dir_path: Option<String> = row.get(7)?;
    let sort_order: i64 = row.get(8)?;
    let created_at: String = row.get(9)?;
    let updated_at: String = row.get(10)?;
    Ok(Album {
        id: AlbumId::from_raw(id),
        repo_id: RepoId::from_raw(repo_id),
        parent_album_id: parent_album_id.map(AlbumId::from_raw),
        name,
        kind: AlbumKind::from_str(&kind).unwrap_or(AlbumKind::Fixed),
        media_type: media_type.as_deref().and_then(AlbumMediaType::from_str),
        sync_root_album_id: sync_root_album_id.map(AlbumId::from_raw),
        sync_dir_path,
        sort_order,
        created_at,
        updated_at,
    })
}

fn row_to_member(row: &Row) -> rusqlite::Result<AlbumMember> {
    let album_id: String = row.get(0)?;
    let file_id: String = row.get(1)?;
    let added_at: String = row.get(2)?;
    let added_by: String = row.get(3)?;
    let pinned: i64 = row.get(4)?;
    Ok(AlbumMember {
        album_id: AlbumId::from_raw(album_id),
        file_id: FileId::from_raw(file_id),
        added_at,
        added_by: AddedBy::from_str(&added_by).unwrap_or(AddedBy::User),
        pinned: pinned != 0,
    })
}

fn row_to_sync_rule(row: &Row) -> rusqlite::Result<AlbumSyncRule> {
    let album_id: String = row.get(0)?;
    let source_id: String = row.get(1)?;
    let include_subsources: i64 = row.get(2)?;
    let media_type: String = row.get(3)?;
    let filter_json: Option<String> = row.get(4)?;
    let sync_mode: String = row.get(5)?;
    let enabled: i64 = row.get(6)?;
    Ok(AlbumSyncRule {
        album_id: AlbumId::from_raw(album_id),
        source_id: SourceId::from_raw(source_id),
        include_subsources: include_subsources != 0,
        media_type: AlbumMediaType::from_str(&media_type).unwrap_or(AlbumMediaType::Multimedia),
        filter_json,
        sync_mode: SyncMode::from_str(&sync_mode).unwrap_or(SyncMode::AddOnly),
        enabled: enabled != 0,
    })
}

fn row_to_sync_state(row: &Row) -> rusqlite::Result<AlbumSyncState> {
    let album_id: String = row.get(0)?;
    let source_id: String = row.get(1)?;
    let last_synced_at: Option<String> = row.get(2)?;
    let last_scan_cursor: Option<String> = row.get(3)?;
    let status: Option<String> = row.get(4)?;
    Ok(AlbumSyncState {
        album_id: AlbumId::from_raw(album_id),
        source_id: SourceId::from_raw(source_id),
        last_synced_at,
        last_scan_cursor,
        status,
    })
}
