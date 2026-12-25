//! 仓库库蓝图仓储（RFC 0007 / D30 / D58）。
//!
//! `blueprints` 表（迁移 0006）：定义按仓库持久化（每仓库一个仓库库文件），
//! 整文档 JSON 存储，save = 整文档替换（对齐 D1 `panel_layouts` 先例）；
//! `is_default` 每仓库唯一，无默认时由消费层回退内置默认蓝图。
//!
//! **版本权威（D58）**：文档内 `schema_version` 为权威，数据库 `schema_version` 列同步写入；
//! 低版本文档（v1）在写库前**归一化到当前版本**，并在打开仓库库时**一次性遍历回写**
//! （`migrate_blueprint_documents`），因此列与文档不会分叉。
//!
//! 语义校验（`BlueprintGraph::validate`）在 hp-core，由命令层在保存前执行；
//! 本仓储只做存储、版本归一化与默认标记维护。

use hp_core::{BlueprintRow, HpError, HpResult};
use rusqlite::{Connection, OptionalExtension, Row, params};

use crate::repo_db::RepoDb;
use hp_db::{now_iso, require_nonempty, store_err, uuid};

/// `blueprints` 表列清单（与迁移 0006 + 0022 顺序一致）。
const BLUEPRINT_COLUMNS: &str =
    "id, repo_id, name, is_default, origin, schema_version, blueprint_json, created_at, updated_at";

/// 受保护的「默认」蓝图保留名（三语）。
pub const PROTECTED_DEFAULT_BLUEPRINT_NAMES: &[&str] = &["默认", "預設", "Default"];

/// 判断名称是否命中受保护的「默认」保留名。
pub fn is_reserved_default_blueprint_name(name: &str) -> bool {
    let trimmed = name.trim();
    PROTECTED_DEFAULT_BLUEPRINT_NAMES.contains(&trimmed)
}

/// 判断蓝图行是否为受保护的出厂「默认」蓝图。
pub fn is_protected_blueprint(row: &BlueprintRow) -> bool {
    row.origin == "seeded" || is_reserved_default_blueprint_name(&row.name)
}

/// 归一化到当前 schema 版本（低版本文档走迁移，D52/D58）。
fn normalize_blueprint_json(json: &str) -> HpResult<(String, i64)> {
    hp_core::normalize_document(json).map_err(HpError::InvalidArgument)
}

/// 打开仓库库时的一次性文档迁移：把低版本蓝图文档迁移到当前版本并回写。
///
/// 返回迁移的文档数。无法解析的文档**保持原样**（读取端会回退内置默认蓝图），
/// 避免因单篇损坏文档导致整个仓库库打不开。
pub(crate) fn migrate_blueprint_documents(conn: &mut Connection) -> HpResult<usize> {
    let rows: Vec<(String, String)> = {
        let mut stmt = conn
            .prepare("SELECT id, blueprint_json FROM blueprints")
            .map_err(|e| store_err("查询待迁移蓝图", e))?;
        let mapped = stmt
            .query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(|e| store_err("读取待迁移蓝图", e))?;
        mapped
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析待迁移蓝图", e))?
    };
    let mut migrated = 0usize;
    for (id, json) in rows {
        match hp_core::migrate_document(&json) {
            Ok(Some(doc)) => {
                conn.execute(
                    "UPDATE blueprints SET blueprint_json = ?2, schema_version = ?3 WHERE id = ?1",
                    params![id, doc.json, doc.schema_version],
                )
                .map_err(|e| store_err("回写迁移后的蓝图", e))?;
                migrated += 1;
            }
            Ok(None) => {}
            Err(_) => {}
        }
    }
    Ok(migrated)
}

impl RepoDb {
    /// 新建蓝图；`blueprint_json` 必须是已通过校验的文档（由命令层保证）。
    pub fn create_blueprint(
        &mut self,
        repo_id: &str,
        name: &str,
        blueprint_json: &str,
    ) -> HpResult<BlueprintRow> {
        require_nonempty(repo_id, "仓库 ID")?;
        require_nonempty(name, "蓝图名")?;
        require_nonempty(blueprint_json, "蓝图内容")?;
        if is_reserved_default_blueprint_name(name) {
            return Err(HpError::InvalidArgument(
                "「默认」为系统保留名，请使用其他名称".into(),
            ));
        }
        let (blueprint_json, schema_version) = normalize_blueprint_json(blueprint_json)?;
        let now = now_iso();
        let row = BlueprintRow {
            id: uuid(),
            repo_id: repo_id.to_string(),
            name: name.to_string(),
            is_default: false,
            origin: "user".to_string(),
            schema_version,
            blueprint_json,
            created_at: now.clone(),
            updated_at: now,
        };
        self.conn()
            .execute(
                "INSERT INTO blueprints
                     (id, repo_id, name, is_default, origin, schema_version, blueprint_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    row.id,
                    row.repo_id,
                    row.name,
                    row.is_default as i64,
                    row.origin,
                    row.schema_version,
                    row.blueprint_json,
                    row.created_at,
                    row.updated_at,
                ],
            )
            .map_err(|e| store_err("写入蓝图", e))?;
        Ok(row)
    }

    /// 系统播种 / 版本升级专用：创建或更新 `origin = 'seeded'` 的「默认」蓝图。
    pub fn ensure_seeded_blueprint(
        &mut self,
        repo_id: &str,
        name: &str,
        blueprint_json: &str,
    ) -> HpResult<BlueprintRow> {
        require_nonempty(repo_id, "仓库 ID")?;
        require_nonempty(name, "蓝图名")?;
        require_nonempty(blueprint_json, "蓝图内容")?;
        let (blueprint_json, schema_version) = normalize_blueprint_json(blueprint_json)?;
        let existing_seeded = self
            .list_blueprints(repo_id)?
            .into_iter()
            .find(|r| r.origin == "seeded" || is_reserved_default_blueprint_name(&r.name));
        if let Some(mut row) = existing_seeded {
            row.name = name.to_string();
            row.origin = "seeded".to_string();
            row.schema_version = schema_version;
            row.blueprint_json = blueprint_json;
            row.updated_at = now_iso();
            self.conn()
                .execute(
                    "UPDATE blueprints
                     SET name = ?2, origin = 'seeded', schema_version = ?3, blueprint_json = ?4, updated_at = ?5
                     WHERE id = ?1",
                    params![row.id, row.name, row.schema_version, row.blueprint_json, row.updated_at],
                )
                .map_err(|e| store_err("更新播种蓝图", e))?;
            return Ok(row);
        }
        let now = now_iso();
        let has_default = self.get_default_blueprint(repo_id)?.is_some();
        let row = BlueprintRow {
            id: uuid(),
            repo_id: repo_id.to_string(),
            name: name.to_string(),
            is_default: !has_default,
            origin: "seeded".to_string(),
            schema_version,
            blueprint_json,
            created_at: now.clone(),
            updated_at: now,
        };
        self.conn()
            .execute(
                "INSERT INTO blueprints
                     (id, repo_id, name, is_default, origin, schema_version, blueprint_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    row.id,
                    row.repo_id,
                    row.name,
                    row.is_default as i64,
                    row.origin,
                    row.schema_version,
                    row.blueprint_json,
                    row.created_at,
                    row.updated_at,
                ],
            )
            .map_err(|e| store_err("写入播种蓝图", e))?;
        Ok(row)
    }

    /// 按 ID 查询蓝图；不存在返回 `None`。
    pub fn get_blueprint(&self, id: &str) -> HpResult<Option<BlueprintRow>> {
        require_nonempty(id, "蓝图 ID")?;
        self.conn()
            .query_row(
                &format!("SELECT {BLUEPRINT_COLUMNS} FROM blueprints WHERE id = ?1"),
                params![id],
                row_to_blueprint,
            )
            .optional()
            .map_err(|e| store_err("查询蓝图", e))
    }

    /// 列出仓库下全部蓝图（按 `updated_at` 倒序，最新在前）。
    pub fn list_blueprints(&self, repo_id: &str) -> HpResult<Vec<BlueprintRow>> {
        require_nonempty(repo_id, "仓库 ID")?;
        let mut stmt = self
            .conn()
            .prepare(&format!(
                "SELECT {BLUEPRINT_COLUMNS} FROM blueprints WHERE repo_id = ?1 ORDER BY updated_at DESC"
            ))
            .map_err(|e| store_err("查询蓝图列表", e))?;
        let rows = stmt
            .query_map(params![repo_id], row_to_blueprint)
            .map_err(|e| store_err("读取蓝图列表", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析蓝图列表", e))?;
        Ok(rows)
    }

    /// 整文档保存（可改名）；`blueprint_json` 必须已通过校验（由命令层保证）。
    pub fn save_blueprint(
        &mut self,
        repo_id: &str,
        id: &str,
        name: &str,
        blueprint_json: &str,
    ) -> HpResult<BlueprintRow> {
        self.save_blueprint_with_options(repo_id, id, name, blueprint_json, false)
    }

    /// 整文档保存；`allow_protected = true` 仅限开发版（Alpha/dev）更新受保护「默认」蓝图，
    /// 并保留其 `origin = 'seeded'` 身份。
    pub fn save_blueprint_with_options(
        &mut self,
        repo_id: &str,
        id: &str,
        name: &str,
        blueprint_json: &str,
        allow_protected: bool,
    ) -> HpResult<BlueprintRow> {
        require_nonempty(repo_id, "仓库 ID")?;
        require_nonempty(id, "蓝图 ID")?;
        require_nonempty(name, "蓝图名")?;
        require_nonempty(blueprint_json, "蓝图内容")?;
        let (blueprint_json, schema_version) = normalize_blueprint_json(blueprint_json)?;
        let existing = self.get_blueprint(id)?;
        let mut row = existing.ok_or_else(|| HpError::NotFound(format!("蓝图不存在: {id}")))?;
        // 仓库 ID 归属校验：蓝图必须属于当前仓库（防御性，仓库库通常单仓库）。
        if row.repo_id != repo_id {
            return Err(HpError::NotFound(format!("蓝图不存在: {id}")));
        }
        let protected = is_protected_blueprint(&row);
        if protected && !allow_protected {
            return Err(HpError::InvalidArgument(
                "「默认」蓝图禁止修改，请另存为新蓝图".into(),
            ));
        }
        if !allow_protected && is_reserved_default_blueprint_name(name) {
            return Err(HpError::InvalidArgument(
                "「默认」为系统保留名，请使用其他名称".into(),
            ));
        }
        row.name = name.to_string();
        if protected && allow_protected {
            row.origin = "seeded".to_string();
        }
        row.blueprint_json = blueprint_json;
        row.schema_version = schema_version;
        row.updated_at = now_iso();
        let n = self
            .conn()
            .execute(
                "UPDATE blueprints SET name = ?2, origin = ?3, schema_version = ?4, blueprint_json = ?5, updated_at = ?6
                 WHERE id = ?1",
                params![id, row.name, row.origin, row.schema_version, row.blueprint_json, row.updated_at],
            )
            .map_err(|e| store_err("更新蓝图", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!("蓝图不存在: {id}")));
        }
        Ok(row)
    }

    /// 删除蓝图；删除默认蓝图后 `get_default_blueprint` 返回 `None`（消费层回退内置默认）。
    pub fn delete_blueprint(&mut self, id: &str) -> HpResult<()> {
        require_nonempty(id, "蓝图 ID")?;
        if let Some(row) = self.get_blueprint(id)?
            && is_protected_blueprint(&row)
        {
            return Err(HpError::InvalidArgument("「默认」蓝图禁止删除".into()));
        }
        let n = self
            .conn()
            .execute("DELETE FROM blueprints WHERE id = ?1", params![id])
            .map_err(|e| store_err("删除蓝图", e))?;
        if n == 0 {
            return Err(HpError::NotFound(format!("蓝图不存在: {id}")));
        }
        Ok(())
    }

    /// 设为默认蓝图：清除仓库内其他默认标记后置位。
    pub fn set_default_blueprint(&mut self, repo_id: &str, id: &str) -> HpResult<()> {
        require_nonempty(repo_id, "仓库 ID")?;
        require_nonempty(id, "蓝图 ID")?;
        // 目标必须存在且属于当前仓库。
        let existing = self.get_blueprint(id)?;
        match existing {
            Some(row) if row.repo_id == repo_id => {}
            _ => return Err(HpError::NotFound(format!("蓝图不存在: {id}"))),
        }
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启设默认事务", e))?;
        tx.execute(
            "UPDATE blueprints SET is_default = 0 WHERE repo_id = ?1",
            params![repo_id],
        )
        .map_err(|e| store_err("清除原默认蓝图", e))?;
        tx.execute(
            "UPDATE blueprints SET is_default = 1, updated_at = ?2 WHERE id = ?1",
            params![id, now_iso()],
        )
        .map_err(|e| store_err("设置默认蓝图", e))?;
        tx.commit().map_err(|e| store_err("提交设默认事务", e))?;
        Ok(())
    }

    /// 读取仓库默认蓝图；未设置返回 `None`。
    pub fn get_default_blueprint(&self, repo_id: &str) -> HpResult<Option<BlueprintRow>> {
        require_nonempty(repo_id, "仓库 ID")?;
        self.conn()
            .query_row(
                &format!(
                    "SELECT {BLUEPRINT_COLUMNS} FROM blueprints WHERE repo_id = ?1 AND is_default = 1 LIMIT 1"
                ),
                params![repo_id],
                row_to_blueprint,
            )
            .optional()
            .map_err(|e| store_err("查询默认蓝图", e))
    }

    /// 仓库内是否已有任何蓝图（供消费层判断是否需要种子默认蓝图）。
    pub fn count_blueprints(&self, repo_id: &str) -> HpResult<i64> {
        self.conn()
            .query_row(
                "SELECT COUNT(*) FROM blueprints WHERE repo_id = ?1",
                params![repo_id],
                |row| row.get(0),
            )
            .map_err(|e| store_err("统计蓝图数量", e))
    }
}

fn row_to_blueprint(row: &Row) -> rusqlite::Result<BlueprintRow> {
    let is_default: i64 = row.get(3)?;
    Ok(BlueprintRow {
        id: row.get(0)?,
        repo_id: row.get(1)?,
        name: row.get(2)?,
        is_default: is_default != 0,
        origin: row.get(4)?,
        schema_version: row.get(5)?,
        blueprint_json: row.get(6)?,
        created_at: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 打开仓库库时的一次性文档迁移：库存 v1 行被迁移并回写（含 `schema_version` 列）。
    ///
    /// 用直连 SQL 伪造"旧版本写下的行"（正常写库路径已归一化，造不出 v1 行）。
    #[test]
    fn open_sweep_migrates_legacy_rows() {
        let dir = tempfile::tempdir().expect("创建临时目录失败");
        let path = dir.path().join("sweep-repo.sqlite3");
        let db = RepoDb::create(&path, "迁移仓库").expect("创建仓库失败");
        let v1 = r#"{"schema_version":1,"nodes":[
          {"key":"ui","type":"interface","name":"主界面"},
          {"key":"c","type":"control","panel_id":"viewer"}
        ],"edges":[]}"#;
        db.conn()
            .execute(
                "INSERT INTO blueprints
                     (id, repo_id, name, is_default, schema_version, blueprint_json, created_at, updated_at)
                 VALUES ('bp-legacy', 'repo-1', '旧图', 1, 1, ?1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
                params![v1],
            )
            .expect("插入旧版行失败");
        db.close().expect("关闭失败");

        // 重新打开 → 迁移已回写
        let db = RepoDb::open(&path).expect("重开仓库失败");
        let row = db
            .get_blueprint("bp-legacy")
            .expect("查询失败")
            .expect("蓝图应存在");
        assert_eq!(row.schema_version, hp_core::BLUEPRINT_SCHEMA_VERSION);
        let graph = hp_core::BlueprintGraph::from_json(&row.blueprint_json).expect("解析失败");
        assert_eq!(graph.schema_version, hp_core::BLUEPRINT_SCHEMA_VERSION);
        assert_eq!(graph.layers.len(), 1);
        assert_eq!(graph.layers[0].name, "主界面");
        assert!(graph.validate().is_empty(), "{:?}", graph.validate());

        // 幂等：再次打开不产生变化
        let before = row.blueprint_json.clone();
        db.close().expect("关闭失败");
        let db = RepoDb::open(&path).expect("重开仓库失败");
        let again = db
            .get_blueprint("bp-legacy")
            .expect("查询失败")
            .expect("蓝图应存在");
        assert_eq!(again.blueprint_json, before, "已是当前版本不应被改写");
    }
}
