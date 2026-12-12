//! 程序实体仓储：`programs` / `program_runs` 两张表的读写（D262 / 规划 §5.2）。
//!
//! ## 与 `file_repo` 的分工
//!
//! 程序根目录在 `files` 里有一条**代表行**（`media_type = 'program'`），它的
//! 身份 / 归属 / tag / 标记全部走 `file_repo` 的既有路径（那是方案 C 的全部价值）。
//! 本文件只管 `files` **表达不了**的那部分：主 exe、版本、简介、封面、图标状态、
//! 运行统计——它们落在 `programs`；每次启动的明细落在 `program_runs`。
//!
//! ## `programs` 行是**可选**的
//!
//! `files` 行存在、`programs` 行不存在 = "已登记为程序，但还没配置主 exe / 版本 / …"。
//! 这是**合法状态**，不是坏数据（规划 §5.2 的建表注释）。读侧因此一律返回
//! `Option`/默认值组合，而不假定扩展行一定在：
//! [`RepoDb::get_program`] 返回 `None` 时调用方必须按"未配置"降级显示。

use hp_core::{
    FileId, FileIndexRow, HpResult, MediaType, PROGRAM_MARK, ProgramScanScope, SourceId,
    ThumbStatus, VerifyStatus,
};
use hp_db::{now_iso, require_nonempty, store_err};
use rusqlite::{OptionalExtension, params};

use crate::repo_db::RepoDb;

/// `programs` 表的列清单（顺序与迁移 0017 一致，末尾追加 0018 的 `scan_scope`）。
///
/// 与 `file_repo::FILE_COLUMNS` 不同，这一份**不进任何 JOIN**：程序扩展行永远按
/// `file_id` 单行取（程序量级是几十到几百，列表页一次取一页的扩展行即可）。
const PROGRAM_COLUMNS: &str = "file_id, exe_relative_path, alt_launches_json, version, version_source, \
     display_name, description, cover_file_name, icon_status, \
     launch_count, total_run_seconds, last_launched_at, created_at, updated_at, scan_scope";

/// 一条程序扩展行（`programs` 表）。
///
/// 字段语义见迁移 `0017_programs.sql` 的注释；这里只重复**容易搞错**的两条：
/// - `exe_relative_path` 是**相对程序根**的路径（不是相对源根、不是绝对路径）；
/// - `version_source` 为 `'manual'` 时目录名**不得**再覆盖 `version`（用户的判定权）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramRow {
    pub file_id: String,
    /// 主 exe 相对程序根的路径；`None` = 尚未确定（面板显示"未设置启动文件"并给候选）。
    pub exe_relative_path: Option<String>,
    /// 备用启动项的 JSON 文本（元素 `{"path": "…", "label": "…"}`）；主 exe 恒为第一项。
    pub alt_launches_json: Option<String>,
    pub version: Option<String>,
    /// `'manual'` | `'dirname'` | `None`。
    pub version_source: Option<String>,
    /// 显示名；`None` = 用目录名（`files.relative_path` 的末段）。
    pub display_name: Option<String>,
    pub description: Option<String>,
    /// 封面图的**裸文件名**（同 `file_covers` 口径）。
    pub cover_file_name: Option<String>,
    /// 0 = 未生成，1 = 已生成，-1 = 失败（失败后不重复尝试，除非用户点"刷新图标"）。
    pub icon_status: i64,
    pub launch_count: i64,
    pub total_run_seconds: i64,
    pub last_launched_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
    /// 程序目录内部的**内容范围**（迁移 0018）。
    ///
    /// 默认 [`ProgramScanScope::None`] = **不索引内部**——这正是本轮性能收益的来源：
    /// 新登记的程序默认一个内部文件都不索引，要素材得用户自己点「扫描媒体/文档/全量」。
    pub scan_scope: ProgramScanScope,
}

/// 一次运行明细（`program_runs` 表的一行）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramRunRow {
    pub id: String,
    pub file_id: String,
    pub started_at: String,
    /// `None` = 会话**未结算**（应用被强杀 / 进程还在跑）。
    pub ended_at: Option<String>,
    /// `None` = 尚未结算；不得当成 0 秒。
    pub seconds: Option<i64>,
    /// 1 = 这个秒数是**估算**的（按该程序最长实测会话估），界面以 `≈` 显示。
    pub estimated: i64,
}

/// 运行统计的聚合结果（`program.runStats` 的三个汇总值）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProgramRunSummary {
    pub launch_count: i64,
    pub total_run_seconds: i64,
    pub last_launched_at: Option<String>,
    /// 已结算会话里**最长**的一次（秒）。`None` = 一条已结算会话都没有。
    ///
    /// 这是"未结算会话估值"的上界来源（裁决 6）：估值恒不超过它，
    /// 避免出现"关机三天再打开 → 一条 72 小时的会话"这种明显不可能的数值。
    pub longest_settled_seconds: Option<i64>,
}

/// 登记程序时需要的字段（[`RepoDb::register_program`] 的入参）。
///
/// 之所以单独一个结构体而不是一堆参数：调用方（桥接层的 `program.register`）要
/// 先做**目录校验**再写库，中途可能因为校验失败放弃——一个结构体让"还没校验完"
/// 与"可以写库"在类型上分开（结构体只在校验通过后才被构造）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewProgram {
    /// 程序根目录在 `files` 里的代表行 id（由调用方先建行、再登记扩展）。
    pub file_id: String,
    /// 目录名做成的默认显示名（`None` = 用 `files.relative_path` 的末段）。
    pub display_name: Option<String>,
    pub exe_relative_path: Option<String>,
    pub alt_launches_json: Option<String>,
    pub version: Option<String>,
    pub version_source: Option<String>,
}

/// 对 `programs` 行的一次**部分更新**（`program.update` 的落点）。
///
/// 每个字段的 `None` 都有两种可能语义，这里用**双重 Option**区分：
/// - `None` = 这个字段**不动**（保持库里原值）；
/// - `Some(None)` = 把这个字段**清空**（写 `NULL`）；
/// - `Some(Some(v))` = 写 `v`。
///
/// 不用"空串代表清空"：`description` 的合法值里就有空串之外的空白，
/// 而 `display_name` 写空串与写 `NULL` 的语义不同（前者是个空名字，后者是"用目录名"）。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProgramPatch {
    pub exe_relative_path: Option<Option<String>>,
    pub alt_launches_json: Option<Option<String>>,
    pub version: Option<Option<String>>,
    pub version_source: Option<Option<String>>,
    pub display_name: Option<Option<String>>,
    pub description: Option<Option<String>>,
    pub cover_file_name: Option<Option<String>>,
}

impl ProgramPatch {
    /// 这一份 patch 是否**什么都没改**（用于"无操作直接返回"与门禁断言）。
    pub fn is_empty(&self) -> bool {
        self.exe_relative_path.is_none()
            && self.alt_launches_json.is_none()
            && self.version.is_none()
            && self.version_source.is_none()
            && self.display_name.is_none()
            && self.description.is_none()
            && self.cover_file_name.is_none()
    }
}

fn row_to_program(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProgramRow> {
    Ok(ProgramRow {
        file_id: row.get(0)?,
        exe_relative_path: row.get(1)?,
        alt_launches_json: row.get(2)?,
        version: row.get(3)?,
        version_source: row.get(4)?,
        display_name: row.get(5)?,
        description: row.get(6)?,
        cover_file_name: row.get(7)?,
        icon_status: row.get(8)?,
        launch_count: row.get(9)?,
        total_run_seconds: row.get(10)?,
        last_launched_at: row.get(11)?,
        created_at: row.get(12)?,
        updated_at: row.get(13)?,
        // 未知取值回落成"不索引"（用户偏好列，不是完整性约束，见 `ProgramScanScope::from_str`）。
        scan_scope: ProgramScanScope::from_str(&row.get::<_, String>(14)?),
    })
}

fn row_to_run(row: &rusqlite::Row<'_>) -> rusqlite::Result<ProgramRunRow> {
    Ok(ProgramRunRow {
        id: row.get(0)?,
        file_id: row.get(1)?,
        started_at: row.get(2)?,
        ended_at: row.get(3)?,
        seconds: row.get(4)?,
        estimated: row.get(5)?,
    })
}

impl RepoDb {
    // ───────────────────────── programs ─────────────────────────

    /// 登记程序扩展行（幂等：已存在则**只补空缺**，不覆盖用户已填的值）。
    ///
    /// **为什么是"补空缺"而不是"整行覆盖"**：`program.register` 是**幂等**命令
    /// （规划 §6 的表格），用户可能对同一个目录重复登记。整行覆盖会把用户手填的
    /// 版本 / 简介 / 主 exe 全部打回登记参数——那是"重复点一下按钮，数据没了"。
    /// 用 `COALESCE(programs.x, excluded.x)`：库里已有值就留着，空着才填。
    pub fn register_program(&mut self, new: &NewProgram) -> HpResult<ProgramRow> {
        require_nonempty(&new.file_id, "程序 file_id")?;
        let now = now_iso();
        self.conn()
            .execute(
                "INSERT INTO programs (file_id, exe_relative_path, alt_launches_json,
                     version, version_source, display_name, description, cover_file_name,
                     icon_status, launch_count, total_run_seconds, last_launched_at,
                     created_at, updated_at, scan_scope)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, NULL, 0, 0, 0, NULL, ?7, ?7, 'none')
                 ON CONFLICT(file_id) DO UPDATE SET
                     exe_relative_path = COALESCE(programs.exe_relative_path, excluded.exe_relative_path),
                     alt_launches_json = COALESCE(programs.alt_launches_json, excluded.alt_launches_json),
                     version           = COALESCE(programs.version, excluded.version),
                     version_source    = COALESCE(programs.version_source, excluded.version_source),
                     display_name      = COALESCE(programs.display_name, excluded.display_name),
                     updated_at        = excluded.updated_at",
                params![
                    new.file_id,
                    new.exe_relative_path,
                    new.alt_launches_json,
                    new.version,
                    new.version_source,
                    new.display_name,
                    now,
                ],
            )
            .map_err(|e| store_err("登记程序", e))?;
        self.get_program(&new.file_id)?
            .ok_or_else(|| hp_core::HpError::Store("登记程序: 登记后读不回刚写入的行".into()))
    }

    /// 取某程序的扩展行；`None` = 该程序**已登记但还没配置**（合法状态）。
    pub fn get_program(&self, file_id: &str) -> HpResult<Option<ProgramRow>> {
        require_nonempty(file_id, "程序 file_id")?;
        self.conn()
            .query_row(
                &format!("SELECT {PROGRAM_COLUMNS} FROM programs WHERE file_id = ?1"),
                params![file_id],
                row_to_program,
            )
            .optional()
            .map_err(|e| store_err("查询程序扩展行", e))
    }

    /// 批量取一页程序的扩展行（`program.list` 用；避免每行一次查询）。
    ///
    /// 返回 `file_id → ProgramRow` 的映射；缺扩展行的程序**不出现在映射里**，
    /// 调用方据此降级成"未配置"。
    pub fn list_programs_for(
        &self,
        file_ids: &[String],
    ) -> HpResult<std::collections::HashMap<String, ProgramRow>> {
        let mut out = std::collections::HashMap::new();
        if file_ids.is_empty() {
            return Ok(out);
        }
        // 占位符个数按入参长度**动态拼**（页大小有上限，`FILE_QUERY_MAX_LIMIT` 兜住），
        // 这里没有游标参数要编号，动态拼不会踩 `?N` 偏移。
        let placeholders = (1..=file_ids.len())
            .map(|i| format!("?{i}"))
            .collect::<Vec<_>>()
            .join(", ");
        let sql =
            format!("SELECT {PROGRAM_COLUMNS} FROM programs WHERE file_id IN ({placeholders})");
        let mut stmt = self
            .conn()
            .prepare(&sql)
            .map_err(|e| store_err("批量查询程序扩展行", e))?;
        let rows = stmt
            .query_map(rusqlite::params_from_iter(file_ids.iter()), row_to_program)
            .map_err(|e| store_err("读取程序扩展行", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析程序扩展行", e))?;
        for row in rows {
            out.insert(row.file_id.clone(), row);
        }
        Ok(out)
    }

    /// 按 [`ProgramPatch`] 更新程序扩展行；返回更新后的行。
    ///
    /// 缺扩展行时返回 `NotFound`：`program.update` 的语义是"改已登记的程序"，
    /// 一个既没有 `files` 行也没有 `programs` 行的 `fileId` 是调用方给错了 id。
    pub fn update_program(&mut self, file_id: &str, patch: &ProgramPatch) -> HpResult<ProgramRow> {
        require_nonempty(file_id, "程序 file_id")?;
        let now = now_iso();
        // 逐列用 `CASE WHEN ?n = 0 THEN <原值> ELSE ?n+1` 表达"不动 / 改 / 清空"：
        // 双重 Option 在 SQL 里没有直接对应物，用两个参数位（标志 + 值）才说得清。
        // 列顺序与 `PROGRAM_COLUMNS` 无关——这是 UPDATE，只影响可改的那七列。
        let set_exe = patch.exe_relative_path.is_some();
        let exe = patch.exe_relative_path.clone().flatten();
        let set_alt = patch.alt_launches_json.is_some();
        let alt = patch.alt_launches_json.clone().flatten();
        let set_ver = patch.version.is_some();
        let ver = patch.version.clone().flatten();
        let set_ver_src = patch.version_source.is_some();
        let ver_src = patch.version_source.clone().flatten();
        let set_name = patch.display_name.is_some();
        let name = patch.display_name.clone().flatten();
        let set_desc = patch.description.is_some();
        let desc = patch.description.clone().flatten();
        let set_cover = patch.cover_file_name.is_some();
        let cover = patch.cover_file_name.clone().flatten();

        let changed = self
            .conn()
            .execute(
                "UPDATE programs SET
                     exe_relative_path = CASE WHEN ?2 = 0 THEN exe_relative_path ELSE ?3 END,
                     icon_status       = CASE WHEN ?2 = 0 THEN icon_status ELSE 0 END,
                     alt_launches_json = CASE WHEN ?4 = 0 THEN alt_launches_json ELSE ?5 END,
                     version           = CASE WHEN ?6 = 0 THEN version ELSE ?7 END,
                     version_source    = CASE WHEN ?8 = 0 THEN version_source ELSE ?9 END,
                     display_name      = CASE WHEN ?10 = 0 THEN display_name ELSE ?11 END,
                     description       = CASE WHEN ?12 = 0 THEN description ELSE ?13 END,
                     cover_file_name   = CASE WHEN ?14 = 0 THEN cover_file_name ELSE ?15 END,
                     updated_at        = ?16
                 WHERE file_id = ?1",
                params![
                    file_id,
                    i64::from(set_exe),
                    exe,
                    i64::from(set_alt),
                    alt,
                    i64::from(set_ver),
                    ver,
                    i64::from(set_ver_src),
                    ver_src,
                    i64::from(set_name),
                    name,
                    i64::from(set_desc),
                    desc,
                    i64::from(set_cover),
                    cover,
                    now,
                ],
            )
            .map_err(|e| store_err("更新程序扩展行", e))?;
        if changed == 0 {
            return Err(hp_core::HpError::NotFound(format!(
                "程序不存在（未登记扩展行）: {file_id}"
            )));
        }
        self.get_program(file_id)?
            .ok_or_else(|| hp_core::HpError::Store("更新程序扩展行: 更新后读不回该行".into()))
    }

    /// 写图标状态（0 未生成 / 1 已生成 / -1 失败）。
    pub fn set_program_icon_status(&mut self, file_id: &str, status: i64) -> HpResult<()> {
        require_nonempty(file_id, "程序 file_id")?;
        self.conn()
            .execute(
                "UPDATE programs SET icon_status = ?2, updated_at = ?3 WHERE file_id = ?1",
                params![file_id, status, now_iso()],
            )
            .map_err(|e| store_err("写程序图标状态", e))?;
        Ok(())
    }

    /// 删除程序扩展行与它的全部运行明细（`program.unregister` 用；**不碰磁盘**）。
    ///
    /// 两张表都在 `purge_repo::DERIVED_TABLES` 里登记过，因此这里与卸载源走的是
    /// 同一组表——不另写一份"哪些表要清"。
    pub fn delete_program(&mut self, file_id: &str) -> HpResult<bool> {
        require_nonempty(file_id, "程序 file_id")?;
        self.conn()
            .execute(
                "DELETE FROM program_runs WHERE file_id = ?1",
                params![file_id],
            )
            .map_err(|e| store_err("删除程序运行明细", e))?;
        let removed = self
            .conn()
            .execute("DELETE FROM programs WHERE file_id = ?1", params![file_id])
            .map_err(|e| store_err("删除程序扩展行", e))?;
        Ok(removed > 0)
    }

    // ───────────────────────── 扫描剪枝 ─────────────────────────

    /// 写某个程序的**内容范围**（`programs.scan_scope`）。
    ///
    /// 落点是 `programs` 而不是 `files`：`files` 表**不能加列**
    /// （`file_repo::FILE_COLUMNS` 的 20 列被相册分页的追加列下标依赖，
    /// 规划 §10.1 的 JOIN 偏移契约），而"这个程序要索引哪些内容"是**程序自己的属性**。
    ///
    /// **幂等**：写同一个值不报错。重复登记 / 重复点菜单都走这里。
    pub fn set_program_scan_scope(
        &mut self,
        file_id: &str,
        scope: ProgramScanScope,
    ) -> HpResult<()> {
        require_nonempty(file_id, "程序 file_id")?;
        self.conn()
            .execute(
                "UPDATE programs SET scan_scope = ?2, updated_at = ?3 WHERE file_id = ?1",
                params![file_id, scope.as_str(), now_iso()],
            )
            .map_err(|e| store_err("写程序内容范围", e))?;
        Ok(())
    }

    /// 某个媒体源下**已登记程序**的 `(相对路径, 内容范围)`（扫描器按源取一��）。
    ///
    /// **为什么扫描器需要它**：扫描要按"档位"处理每个目录，而档位取决于
    /// ① 这个目录**是不是已登记的程序根**（是 ⇒ `program_shallow` 或用户选定的范围）、
    /// ② 不是的话，它**像不像程序**（像 ⇒ `program_candidate`，不递归）。
    ///
    /// 缺扩展行的程序（`files` 行在、`programs` 行不在 = "已登记但未配置"）按
    /// [`ProgramScanScope::None`] 处理——那是**合法状态**（规划 §5.2），
    /// 对扫描而言就是"不索引内部"。
    ///
    /// **只取 `missing_status = 0` 的行**：程序根目录在磁盘上不在了（被删 / 搬走）时，
    /// 它的代表行会被缺失检测置位；那一条**不该再剪枝**（否则用户把它移回来后
    /// 目录树里永远少一块）。
    pub fn program_scan_scopes(
        &self,
        source_id: &str,
    ) -> HpResult<Vec<(String, ProgramScanScope)>> {
        require_nonempty(source_id, "媒体源 ID")?;
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT f.relative_path, COALESCE(p.scan_scope, 'none') \
                 FROM files f LEFT JOIN programs p ON p.file_id = f.id \
                 WHERE f.source_id = ?1 AND f.media_type = 'program' AND f.missing_status = 0",
            )
            .map_err(|e| store_err("查询程序内容范围", e))?;
        let rows = stmt
            .query_map(params![source_id], |row| {
                let scope: String = row.get(1)?;
                Ok((row.get(0)?, ProgramScanScope::from_str(&scope)))
            })
            .map_err(|e| store_err("读取程序内容范围", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析程序内容范围", e))?;
        Ok(rows)
    }

    /// 已登记的程序根相对路径集合（`scanner` 的 `filter_entry` 剪枝判据）。
    ///
    /// **判据只能是"已登记"，不能是启发式**（规划 §10.3 的反例）：`F:\YX` 的实测样本
    /// 里 `SLG\多娜多娜\多娜多娜ver1.1\` 才是含 exe 的那层，而用户登记的是
    /// `多娜多娜`——"扫到 exe 就剪枝"会把父目录与同级的存档包一起剪掉，
    /// 那是"用户没登记的东西被程序自己决定了"。
    ///
    /// 只取 `program` 行的 `(source_id, relative_path)`：调用方按源分桶后按前缀比对。
    pub fn program_root_prefixes(&self, source_id: &str) -> HpResult<Vec<String>> {
        require_nonempty(source_id, "媒体源 ID")?;
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT relative_path FROM files \
                 WHERE source_id = ?1 AND media_type = 'program' AND missing_status = 0",
            )
            .map_err(|e| store_err("查询程序根", e))?;
        let rows = stmt
            .query_map(params![source_id], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取程序根", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析程序根", e))?;
        Ok(rows)
    }

    /// 已登记的程序根的 `(相对路径, 程序行 id)`（**源目录树**的"这是程序"标记用）。
    ///
    /// 与 [`Self::program_root_prefixes`] 同源、同过滤条件（`missing_status = 0`），
    /// 区别只在于**多带一列 id**——目录树要据此告诉前端"这个节点是程序"，
    /// 而「取消登记」那条命令要的**恰恰是程序行的 id**（`program.unregister` 的入参）。
    ///
    /// 一次查询取两列（不是两次查询）：目录树里每个节点都要比对这张表，
    /// 两次查询会让 IO 翻倍。
    pub fn program_root_entries(&self, source_id: &str) -> HpResult<Vec<(String, String)>> {
        require_nonempty(source_id, "媒体源 ID")?;
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT relative_path, id FROM files \
                 WHERE source_id = ?1 AND media_type = 'program' AND missing_status = 0",
            )
            .map_err(|e| store_err("查询程序根", e))?;
        let rows = stmt
            .query_map(params![source_id], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| store_err("读取程序根", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析程序根", e))?;
        Ok(rows)
    }

    // ───────────────────────── program_runs ─────────────────────────

    /// 落一条"开始运行"明细；返回 `runId`。
    ///
    /// **同时把 `programs.launch_count` 加一**：启动次数在启动那一刻就已经确定了，
    /// 没必要等结算（进程可能一直跑到应用退出）。`last_launched_at` 同理。
    /// 时长（`total_run_seconds`）**不在这里加**——那要等 `ended_at`。
    pub fn start_program_run(&mut self, file_id: &str) -> HpResult<ProgramRunRow> {
        require_nonempty(file_id, "程序 file_id")?;
        let now = now_iso();
        let id = hp_db::uuid();
        self.conn()
            .execute(
                "INSERT INTO program_runs (id, file_id, started_at, ended_at, seconds, estimated)
                 VALUES (?1, ?2, ?3, NULL, NULL, 0)",
                params![id, file_id, now],
            )
            .map_err(|e| store_err("记录程序启动", e))?;
        self.conn()
            .execute(
                "UPDATE programs SET launch_count = launch_count + 1, last_launched_at = ?2, \
                     updated_at = ?2 WHERE file_id = ?1",
                params![file_id, now],
            )
            .map_err(|e| store_err("累加程序启动次数", e))?;
        Ok(ProgramRunRow {
            id,
            file_id: file_id.to_string(),
            started_at: now,
            ended_at: None,
            seconds: None,
            estimated: 0,
        })
    }

    /// 结算一条运行明细（进程退出 / 应用退出时子进程仍在跑）：写 `ended_at` + `seconds`
    /// 并把秒数累加进 `programs.total_run_seconds`。
    ///
    /// **幂等**：`WHERE ended_at IS NULL` 保证同一条明细只结算一次——
    /// 应用退出钩子与 `child.wait()` 线程可能同时对同一条会话动作，
    /// 两次结算会让累计时长为成倍。
    pub fn settle_program_run(&mut self, run_id: &str, seconds: i64) -> HpResult<bool> {
        require_nonempty(run_id, "运行明细 ID")?;
        let seconds = seconds.max(0);
        let now = now_iso();
        // 先按主键 + `ended_at IS NULL` 条件抢先登记结算，**抢到才加时长**。
        let changed = self
            .conn()
            .execute(
                "UPDATE program_runs SET ended_at = ?2, seconds = ?3, estimated = 0 \
                 WHERE id = ?1 AND ended_at IS NULL",
                params![run_id, now, seconds],
            )
            .map_err(|e| store_err("结算程序运行", e))?;
        if changed == 0 {
            return Ok(false);
        }
        self.conn()
            .execute(
                "UPDATE programs SET total_run_seconds = total_run_seconds + ?2, updated_at = ?3 \
                 WHERE file_id = (SELECT file_id FROM program_runs WHERE id = ?1)",
                params![run_id, seconds, now],
            )
            .map_err(|e| store_err("累加程序运行时长", e))?;
        Ok(true)
    }

    /// 把某条**未结算**明细按估值结算（裁决 6），并置 `estimated = 1`。
    ///
    /// 估值取 `max(该程序已结算会话的 seconds)`；一条已结算会话都没有时取 0
    /// （首次启动就被强杀）。**估值同样累加进 `total_run_seconds`**——否则
    /// "启动 10 次、强杀 9 次"的程序累计时长会离谱地小。
    pub fn settle_program_run_estimated(&mut self, run_id: &str) -> HpResult<Option<i64>> {
        require_nonempty(run_id, "运行明细 ID")?;
        let file_id: Option<String> = self
            .conn()
            .query_row(
                "SELECT file_id FROM program_runs WHERE id = ?1 AND ended_at IS NULL",
                params![run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_err("查询未结算运行", e))?;
        let Some(file_id) = file_id else {
            return Ok(None);
        };
        let estimate = self.program_estimated_seconds(&file_id)?;
        let now = now_iso();
        let changed = self
            .conn()
            .execute(
                "UPDATE program_runs SET ended_at = ?2, seconds = ?3, estimated = 1 \
                 WHERE id = ?1 AND ended_at IS NULL",
                params![run_id, now, estimate],
            )
            .map_err(|e| store_err("按估值结算程序运行", e))?;
        if changed == 0 {
            return Ok(None);
        }
        self.conn()
            .execute(
                "UPDATE programs SET total_run_seconds = total_run_seconds + ?2, updated_at = ?3 \
                 WHERE file_id = ?1",
                params![file_id, estimate, now],
            )
            .map_err(|e| store_err("累加估算运行时长", e))?;
        Ok(Some(estimate))
    }

    /// **撤掉**一条尚未结算的运行明细（启动失败时用）。
    ///
    /// 为什么不是"结算成 0 秒"：用户会看到"启动 1 次 · 累计 0 秒"，而进程**根本没起来**
    /// （缺 DLL / 需要管理员 / 文件被杀软拦了）。那两次记录都不是事实——真相是"这次没启动"，
    /// 因此把明细删掉、并把 `launch_count` 减回去。
    ///
    /// 已经结算过的行**不动**（`ended_at IS NOT NULL`）：那种情况是"起来了、跑完又退了"，
    /// 只是我们的 `spawn` 没拿到 child（极少见），不该抹掉一次真实的运行。
    pub fn abort_program_run(&mut self, run_id: &str) -> HpResult<bool> {
        require_nonempty(run_id, "运行明细 ID")?;
        let file_id: Option<String> = self
            .conn()
            .query_row(
                "SELECT file_id FROM program_runs WHERE id = ?1 AND ended_at IS NULL",
                params![run_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| store_err("查询待撤销运行", e))?;
        let Some(file_id) = file_id else {
            return Ok(false);
        };
        self.conn()
            .execute("DELETE FROM program_runs WHERE id = ?1", params![run_id])
            .map_err(|e| store_err("撤销程序运行", e))?;
        // `launch_count` 与 `last_launched_at` 在 `start_program_run` 里已经加过，
        // 这里退回去。`total_run_seconds` 没动过（时长只在结算时加）。
        self.conn()
            .execute(
                "UPDATE programs SET launch_count = MAX(launch_count - 1, 0), updated_at = ?2 \
                 WHERE file_id = ?1",
                params![file_id, now_iso()],
            )
            .map_err(|e| store_err("回退程序启动次数", e))?;
        Ok(true)
    }

    /// 该程序的**估值秒数**（裁决 6）：`max(已结算会话的 seconds)`，一条都没有则为 0。
    ///
    /// **未结算的行不参与**（`seconds IS NULL` 的 `MAX` 会被 SQLite 忽略，
    /// 但显式写出来是为了让"估值只由实测支撑"这条意图在 SQL 里看得见）。
    pub fn program_estimated_seconds(&self, file_id: &str) -> HpResult<i64> {
        require_nonempty(file_id, "程序 file_id")?;
        self.conn()
            .query_row(
                "SELECT COALESCE(MAX(seconds), 0) FROM program_runs \
                 WHERE file_id = ?1 AND ended_at IS NOT NULL AND seconds IS NOT NULL",
                params![file_id],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|e| store_err("查询程序最长会话", e))
    }

    /// 该程序全部**未结算**的运行明细 id（应用启动时逐条按估值结算）。
    pub fn list_unsettled_run_ids(&self, file_id: &str) -> HpResult<Vec<String>> {
        require_nonempty(file_id, "程序 file_id")?;
        let mut stmt = self
            .conn()
            .prepare("SELECT id FROM program_runs WHERE file_id = ?1 AND ended_at IS NULL")
            .map_err(|e| store_err("查询未结算运行明细", e))?;
        let rows = stmt
            .query_map(params![file_id], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取未结算运行明细", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析未结算运行明细", e))?;
        Ok(rows)
    }

    /// 库里**所有**未结算的运行明细 id（启动期收敛用；跨程序）。
    pub fn list_all_unsettled_run_ids(&self) -> HpResult<Vec<String>> {
        let mut stmt = self
            .conn()
            .prepare("SELECT id FROM program_runs WHERE ended_at IS NULL ORDER BY started_at")
            .map_err(|e| store_err("查询全部未结算运行明细", e))?;
        let rows = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取全部未结算运行明细", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析全部未结算运行明细", e))?;
        Ok(rows)
    }

    /// 最近 N 次运行明细（按 `started_at` 倒序）。
    pub fn list_program_runs(&self, file_id: &str, limit: i64) -> HpResult<Vec<ProgramRunRow>> {
        require_nonempty(file_id, "程序 file_id")?;
        let limit = limit.clamp(1, 500);
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT id, file_id, started_at, ended_at, seconds, estimated \
                 FROM program_runs WHERE file_id = ?1 \
                 ORDER BY started_at DESC, id DESC LIMIT ?2",
            )
            .map_err(|e| store_err("查询程序运行明细", e))?;
        let rows = stmt
            .query_map(params![file_id, limit], row_to_run)
            .map_err(|e| store_err("读取程序运行明细", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析程序运行明细", e))?;
        Ok(rows)
    }

    /// 运行统计的聚合（`program.runStats` 的三个汇总值 + 估值上界）。
    ///
    /// **统计从明细重算而不是直接读 `programs` 的三个冗余列**：那三列是快照，
    /// 快照与明细不一致时（历史库、被强杀后没走结算路径）以明细为准。
    /// 三个冗余列的存在理由是**列表页零聚合**，不是"统计的唯一来源"。
    pub fn program_run_summary(&self, file_id: &str) -> HpResult<ProgramRunSummary> {
        require_nonempty(file_id, "程序 file_id")?;
        let (launch_count, total, last): (i64, i64, Option<String>) = self
            .conn()
            .query_row(
                "SELECT COUNT(*), COALESCE(SUM(COALESCE(seconds, 0)), 0), MAX(started_at) \
                 FROM program_runs WHERE file_id = ?1",
                params![file_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .map_err(|e| store_err("查询程序运行统计", e))?;
        let longest: i64 = self
            .conn()
            .query_row(
                "SELECT COALESCE(MAX(seconds), 0) FROM program_runs \
                 WHERE file_id = ?1 AND ended_at IS NOT NULL AND seconds IS NOT NULL",
                params![file_id],
                |row| row.get(0),
            )
            .map_err(|e| store_err("查询程序最长会话", e))?;
        Ok(ProgramRunSummary {
            launch_count,
            total_run_seconds: total,
            last_launched_at: last,
            // `0` 与 "一条已结算会话都没有" 在数值上无法区分，但对**上界**用途而言
            // 两者等价（估值上界都是 0），因此 `None` 只保留给"确实一条都没有"的语义需要。
            longest_settled_seconds: Some(longest),
        })
    }

    // ============================== 忽略清单（迁移 0019） ==============================

    /// 将某目录加入程序忽略清单（幂等）。全自动扫描不再将其自动登记为程序。
    pub fn ignore_program_dir(&mut self, source_id: &str, dir_relative_path: &str) -> HpResult<()> {
        require_nonempty(source_id, "媒体源 ID")?;
        require_nonempty(dir_relative_path, "程序目录相对路径")?;
        let now = now_iso();
        self.conn()
            .execute(
                "INSERT OR IGNORE INTO program_ignores (source_id, dir_relative_path, created_at) \
                 VALUES (?1, ?2, ?3)",
                params![source_id, dir_relative_path, now],
            )
            .map_err(|e| store_err("加入程序忽略清单", e))?;
        Ok(())
    }

    /// 将某目录从程序忽略清单移除（返回是否确实移除了一条记录）。
    pub fn unignore_program_dir(
        &mut self,
        source_id: &str,
        dir_relative_path: &str,
    ) -> HpResult<bool> {
        require_nonempty(source_id, "媒体源 ID")?;
        require_nonempty(dir_relative_path, "程序目录相对路径")?;
        let n = self
            .conn()
            .execute(
                "DELETE FROM program_ignores WHERE source_id = ?1 AND dir_relative_path = ?2",
                params![source_id, dir_relative_path],
            )
            .map_err(|e| store_err("移除程序忽略清单", e))?;
        Ok(n > 0)
    }

    /// 列出某源（或全仓库）已忽略的程序目录清单。
    pub fn list_ignored_program_dirs(
        &self,
        source_id: Option<&str>,
    ) -> HpResult<Vec<ProgramIgnoreRow>> {
        let mut out = Vec::new();
        match source_id.filter(|s| !s.trim().is_empty()) {
            Some(sid) => {
                let mut stmt = self
                    .conn()
                    .prepare(
                        "SELECT source_id, dir_relative_path, created_at \
                         FROM program_ignores WHERE source_id = ?1 \
                         ORDER BY dir_relative_path ASC",
                    )
                    .map_err(|e| store_err("查询程序忽略清单", e))?;
                let rows = stmt
                    .query_map(params![sid], |row| {
                        Ok(ProgramIgnoreRow {
                            source_id: row.get(0)?,
                            dir_relative_path: row.get(1)?,
                            created_at: row.get(2)?,
                        })
                    })
                    .map_err(|e| store_err("读取程序忽略清单", e))?;
                for r in rows {
                    out.push(r.map_err(|e| store_err("解析程序忽略清单", e))?);
                }
            }
            None => {
                let mut stmt = self
                    .conn()
                    .prepare(
                        "SELECT source_id, dir_relative_path, created_at \
                         FROM program_ignores \
                         ORDER BY source_id ASC, dir_relative_path ASC",
                    )
                    .map_err(|e| store_err("查询程序忽略清单", e))?;
                let rows = stmt
                    .query_map([], |row| {
                        Ok(ProgramIgnoreRow {
                            source_id: row.get(0)?,
                            dir_relative_path: row.get(1)?,
                            created_at: row.get(2)?,
                        })
                    })
                    .map_err(|e| store_err("读取程序忽略清单", e))?;
                for r in rows {
                    out.push(r.map_err(|e| store_err("解析程序忽略清单", e))?);
                }
            }
        }
        Ok(out)
    }

    /// 仅取某源下已忽略的程序相对路径（供扫描器 [`StrategyResolver`] 过滤用）。
    pub fn ignored_program_dirs_for_source(&self, source_id: &str) -> HpResult<Vec<String>> {
        require_nonempty(source_id, "媒体源 ID")?;
        let mut stmt = self
            .conn()
            .prepare(
                "SELECT dir_relative_path FROM program_ignores WHERE source_id = ?1 \
                 ORDER BY dir_relative_path ASC",
            )
            .map_err(|e| store_err("查询源程序忽略路径", e))?;
        let rows = stmt
            .query_map(params![source_id], |row| row.get::<_, String>(0))
            .map_err(|e| store_err("读取源程序忽略路径", e))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| store_err("解析源程序忽略路径", e))?);
        }
        Ok(out)
    }

    /// 扫描器全自动识别程序目录后调用的幂等落库入口。
    ///
    /// - 若该路径已被索引为非程序行，返回 `Ok(None)` 不覆盖；
    /// - 若尚未登记，则建 `files` 代表行（`media_type = 'program'`、`content_hash = NULL`）、
    ///   `programs` 扩展行及默认 `program` 标记；
    /// - 若已登记，只按 `register_program` 的"只补空缺"口径补全。
    pub fn auto_register_program_root(
        &mut self,
        source_id: &str,
        dir_relative_path: &str,
        mtime: &str,
        exe_relative_path: Option<&str>,
    ) -> HpResult<Option<String>> {
        require_nonempty(source_id, "媒体源 ID")?;
        require_nonempty(dir_relative_path, "程序目录相对路径")?;
        let existing = self.get_file_by_path(source_id, dir_relative_path)?;
        let file_id = match existing {
            Some(row) => {
                if !row.media_type.is_program() {
                    return Ok(None);
                }
                row.id.as_str().to_string()
            }
            None => {
                let now = now_iso();
                let id = FileId::generate();
                self.upsert_file(&FileIndexRow {
                    id: id.clone(),
                    source_id: SourceId::from_raw(source_id.to_string()),
                    relative_path: dir_relative_path.to_string(),
                    media_type: MediaType::Program,
                    marks: Vec::new(),
                    content_hash: None,
                    content_hash_algo: None,
                    content_hash_algo_version: None,
                    perceptual_hash: None,
                    perceptual_hash_algo: None,
                    perceptual_hash_algo_version: None,
                    size: 0,
                    mtime: mtime.to_string(),
                    width: None,
                    height: None,
                    scan_time: now,
                    verify_status: VerifyStatus::Ok,
                    thumb_status: ThumbStatus::NotGenerated,
                    missing_status: 0,
                    media_info_json: None,
                })?;
                id.as_str().to_string()
            }
        };
        self.register_program(&NewProgram {
            file_id: file_id.clone(),
            display_name: None,
            exe_relative_path: exe_relative_path
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            alt_launches_json: None,
            version: None,
            version_source: None,
        })?;
        self.add_file_mark(&file_id, PROGRAM_MARK)?;
        Ok(Some(file_id))
    }
}

/// 一条程序忽略记录（`program_ignores` 表）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProgramIgnoreRow {
    pub source_id: String,
    pub dir_relative_path: String,
    pub created_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 建一个临时仓库库并插入一条程序代表行（其余用例据此测扩展行读写）。
    fn db_with_program() -> (RepoDb, String, tempfile::TempDir) {
        let dir = tempfile::tempdir().expect("创建临时目录失败");
        let path = dir.path().join("repo.db");
        let db = RepoDb::create(&path, "程序仓库").expect("建库失败");
        let source_id = "s1";
        db.conn()
            .execute(
                "INSERT INTO sources (id, repo_id, local_path, alias, parent_source_id, mounted, mounted_at) \
                 VALUES (?1, 'r1', 'E:/media', NULL, NULL, 1, ?2)",
                params![source_id, now_iso()],
            )
            .expect("插入源");
        let file_id = "f1";
        db.conn()
            .execute(
                "INSERT INTO files (id, source_id, relative_path, media_type, subtype, \
                     content_hash, content_hash_algo, content_hash_algo_version, \
                     perceptual_hash, perceptual_hash_algo, perceptual_hash_algo_version, \
                     size, mtime, scan_time, verify_status, thumb_status, missing_status, media_info_json, \
                     width, height) \
                 VALUES (?1, ?2, 'Games/Alice', 'program', NULL, \
                     NULL, NULL, NULL, NULL, NULL, NULL, 0, ?3, ?3, 'ok', 0, 0, NULL, NULL, NULL)",
                params![file_id, source_id, now_iso()],
            )
            .expect("插入程序行");
        (db, file_id.to_string(), dir)
    }

    #[test]
    fn register_is_idempotent_and_does_not_clobber_user_values() {
        // 重复登记不得把用户手填的值打回登记参数（"重复点一下按钮，数据没了"）。
        let (mut db, file_id, _dir) = db_with_program();
        let first = NewProgram {
            file_id: file_id.clone(),
            display_name: Some("爱丽丝".into()),
            exe_relative_path: Some("Game.exe".into()),
            alt_launches_json: None,
            version: Some("1.0".into()),
            version_source: Some("dirname".into()),
        };
        db.register_program(&first).expect("首次登记");
        db.update_program(
            &file_id,
            &ProgramPatch {
                version: Some(Some("1.2".into())),
                version_source: Some(Some("manual".into())),
                ..ProgramPatch::default()
            },
        )
        .expect("改版本");

        let second = NewProgram {
            file_id: file_id.clone(),
            display_name: Some("另一个名字".into()),
            exe_relative_path: Some("Other.exe".into()),
            alt_launches_json: None,
            version: Some("9.9".into()),
            version_source: Some("dirname".into()),
        };
        let row = db.register_program(&second).expect("重复登记");
        assert_eq!(row.version.as_deref(), Some("1.2"), "手填版本不得被覆盖");
        assert_eq!(row.version_source.as_deref(), Some("manual"));
        assert_eq!(
            row.display_name.as_deref(),
            Some("爱丽丝"),
            "显示名不得被覆盖"
        );
        assert_eq!(row.exe_relative_path.as_deref(), Some("Game.exe"));
    }

    #[test]
    fn program_row_is_optional_after_registering_only_the_files_row() {
        // `programs` 行不存在 = "已登记但未配置"，是合法状态而不是坏数据。
        let (db, file_id, _dir) = db_with_program();
        assert_eq!(db.get_program(&file_id).expect("查询"), None);
    }

    #[test]
    fn patch_distinguishes_untouched_from_cleared() {
        let (mut db, file_id, _dir) = db_with_program();
        db.register_program(&NewProgram {
            file_id: file_id.clone(),
            display_name: Some("名字".into()),
            exe_relative_path: None,
            alt_launches_json: None,
            version: Some("1.0".into()),
            version_source: Some("manual".into()),
        })
        .expect("登记");

        // `None` = 不动：只改 description，版本必须原样留着。
        db.update_program(
            &file_id,
            &ProgramPatch {
                description: Some(Some("简介".into())),
                ..ProgramPatch::default()
            },
        )
        .expect("改简介");
        let row = db.get_program(&file_id).unwrap().unwrap();
        assert_eq!(row.version.as_deref(), Some("1.0"));

        // `Some(None)` = 清空。
        db.update_program(
            &file_id,
            &ProgramPatch {
                version: Some(None),
                ..ProgramPatch::default()
            },
        )
        .expect("清版本");
        let row = db.get_program(&file_id).unwrap().unwrap();
        assert_eq!(row.version, None, "Some(None) 必须真的写 NULL");
        assert_eq!(row.version_source.as_deref(), Some("manual"), "其它列不动");
    }

    #[test]
    fn launch_count_counts_at_start_but_duration_waits_for_settlement() {
        let (mut db, file_id, _dir) = db_with_program();
        db.register_program(&NewProgram {
            file_id: file_id.clone(),
            display_name: None,
            exe_relative_path: Some("Game.exe".into()),
            alt_launches_json: None,
            version: None,
            version_source: None,
        })
        .expect("登记");

        let run = db.start_program_run(&file_id).expect("启动");
        let row = db.get_program(&file_id).unwrap().unwrap();
        assert_eq!(row.launch_count, 1, "启动次数在启动那一刻就确定");
        assert_eq!(row.total_run_seconds, 0, "时长要等结算");
        assert!(row.last_launched_at.is_some());

        // 结算幂等：同一条明细两次结算只加一次时长。
        assert!(db.settle_program_run(&run.id, 120).expect("结算"));
        assert!(!db.settle_program_run(&run.id, 120).expect("重复结算"));
        let row = db.get_program(&file_id).unwrap().unwrap();
        assert_eq!(row.total_run_seconds, 120, "重复结算不得翻倍");
    }

    #[test]
    fn unsettled_session_is_estimated_by_the_longest_settled_one() {
        // 裁决 6：按"已记录到的最长会话"估一个值，并落 estimated = 1。
        let (mut db, file_id, _dir) = db_with_program();
        db.register_program(&NewProgram {
            file_id: file_id.clone(),
            display_name: None,
            exe_relative_path: None,
            alt_launches_json: None,
            version: None,
            version_source: None,
        })
        .expect("登记");

        // 三次已结算会话：60 / 300 / 120 ⇒ 最长 300。
        for secs in [60i64, 300, 120] {
            let run = db.start_program_run(&file_id).expect("启动");
            assert!(db.settle_program_run(&run.id, secs).expect("结算"));
        }
        assert_eq!(db.program_estimated_seconds(&file_id).unwrap(), 300);

        // 一条未结算会话（模拟应用被强杀）→ 按 300 估。
        let killed = db.start_program_run(&file_id).expect("启动");
        assert_eq!(
            db.list_unsettled_run_ids(&file_id).unwrap(),
            vec![killed.id.clone()]
        );
        let est = db
            .settle_program_run_estimated(&killed.id)
            .expect("估值结算");
        assert_eq!(est, Some(300), "估值必须等于最长实测会话");
        let runs = db.list_program_runs(&file_id, 10).expect("明细");
        let settled = runs.iter().find(|r| r.id == killed.id).unwrap();
        assert_eq!(settled.estimated, 1, "估值必须落 estimated = 1");
        assert_eq!(settled.seconds, Some(300));
        // 累计时长含这一次估值。
        assert_eq!(
            db.get_program(&file_id).unwrap().unwrap().total_run_seconds,
            60 + 300 + 120 + 300
        );
    }

    #[test]
    fn first_launch_killed_estimates_zero_instead_of_borrowing() {
        // 一条已结算会话都没有时回落为 0（不借别的东西充数），仍标 estimated = 1。
        let (mut db, file_id, _dir) = db_with_program();
        db.register_program(&NewProgram {
            file_id: file_id.clone(),
            display_name: None,
            exe_relative_path: None,
            alt_launches_json: None,
            version: None,
            version_source: None,
        })
        .expect("登记");
        let killed = db.start_program_run(&file_id).expect("启动");
        assert_eq!(
            db.settle_program_run_estimated(&killed.id).unwrap(),
            Some(0)
        );
        let runs = db.list_program_runs(&file_id, 10).unwrap();
        assert_eq!(runs[0].seconds, Some(0));
        assert_eq!(runs[0].estimated, 1);
    }

    #[test]
    fn program_root_prefixes_come_from_registered_rows_only() {
        // 剪枝判据 = "已登记的程序根"，**不是**"扫到 exe 就剪枝"（规划 §10.3）。
        let (mut db, file_id, _dir) = db_with_program();
        assert_eq!(
            db.program_root_prefixes("s1").expect("取程序根"),
            vec!["Games/Alice".to_string()]
        );
        // 取消登记（删 `files` 代表行）后立刻恢复递归（同一处判据，天然跟随登记状态）。
        // `delete_files` 会沿着 `purge_repo::DERIVED_TABLES` 把 `programs` / `program_runs`
        // 一起带走——这就是两张新表必须登记在那张清单里的直接收益。
        assert_eq!(db.delete_files(&[file_id]).expect("删代表行"), 1);
        assert!(db.program_root_prefixes("s1").unwrap().is_empty());
    }

    /// D264：目录树要用的那份清单**多带一列 id**（「取消登记」命令要的正是它），
    /// 且与 `program_root_prefixes` **同一批行**——两份清单若漂移，
    /// 界面就会给一个没有 id 的程序节点显示「取消登记」。
    #[test]
    fn program_root_entries_carry_the_file_id_alongside_the_path() {
        let (mut db, file_id, _dir) = db_with_program();
        let entries = db.program_root_entries("s1").expect("取程序根");
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].0, "Games/Alice");
        assert_eq!(entries[0].1, file_id, "id 必须是程序行的 id");
        // 与只取路径的那份**逐条一致**（同一处判据、同一批行）。
        let paths: Vec<String> = db.program_root_prefixes("s1").expect("取程序根");
        let from_entries: Vec<String> = entries.into_iter().map(|(p, _)| p).collect();
        assert_eq!(from_entries, paths);
        // 取消登记后两份都空。
        db.delete_files(&[file_id]).expect("删代表行");
        assert!(db.program_root_entries("s1").unwrap().is_empty());
    }

    #[test]
    fn summary_is_recomputed_from_runs_not_from_the_snapshot_columns() {
        let (mut db, file_id, _dir) = db_with_program();
        db.register_program(&NewProgram {
            file_id: file_id.clone(),
            display_name: None,
            exe_relative_path: None,
            alt_launches_json: None,
            version: None,
            version_source: None,
        })
        .expect("登记");
        let a = db.start_program_run(&file_id).expect("启动");
        db.settle_program_run(&a.id, 100).expect("结算");
        let b = db.start_program_run(&file_id).expect("启动");
        db.settle_program_run(&b.id, 40).expect("结算");

        let summary = db.program_run_summary(&file_id).expect("聚合");
        assert_eq!(summary.launch_count, 2);
        assert_eq!(summary.total_run_seconds, 140);
        assert_eq!(summary.longest_settled_seconds, Some(100));
    }
}
