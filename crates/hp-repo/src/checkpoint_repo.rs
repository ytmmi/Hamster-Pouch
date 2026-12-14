//! AI 助手回合检查点的仓库库快照采集与回退恢复（tags / albums / ratings / blueprints）。

use hp_core::HpResult;
use hp_db::store_err;
use rusqlite::params;

use crate::RepoDb;

pub type TagSnapshotRow = (String, String, String, Option<String>);
pub type FileTagSnapshotRow = (String, String, String);
pub type RatingSnapshotRow = (String, i64, String);
pub type AlbumSnapshotRow = (
    String,
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    String,
    String,
    Option<String>,
    Option<String>,
    i64,
);
pub type AlbumMemberSnapshotRow = (String, String, String, String, i64);
pub type BlueprintSnapshotRow = (String, String, String, i64, i64, String, String, String);

#[derive(Debug, Clone)]
pub struct RepoStateData {
    pub tags: Vec<TagSnapshotRow>,
    pub file_tags: Vec<FileTagSnapshotRow>,
    pub ratings: Vec<RatingSnapshotRow>,
    pub albums: Vec<AlbumSnapshotRow>,
    pub album_member: Vec<AlbumMemberSnapshotRow>,
    pub blueprints: Vec<BlueprintSnapshotRow>,
}

impl RepoDb {
    pub fn capture_ai_checkpoint_data(&self) -> HpResult<RepoStateData> {
        let conn = self.conn();

        let mut s1 = conn
            .prepare("SELECT id, repo_id, name, color FROM tags")
            .map_err(|e| store_err("采集标签快照", e))?;
        let tags = s1
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .map_err(|e| store_err("读取标签快照", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析标签快照", e))?;

        let mut s2 = conn
            .prepare("SELECT file_id, tag_id, created_at FROM file_tags")
            .map_err(|e| store_err("采集文件标签快照", e))?;
        let file_tags = s2
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| store_err("读取文件标签快照", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析文件标签快照", e))?;

        let mut s3 = conn
            .prepare("SELECT file_id, rating, updated_at FROM ratings")
            .map_err(|e| store_err("采集评分快照", e))?;
        let ratings = s3
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| store_err("读取评分快照", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析评分快照", e))?;

        let mut s4 = conn
            .prepare(
                "SELECT id, repo_id, parent_album_id, name, kind, media_type, created_at, updated_at, sync_root_album_id, sync_dir_path, sort_order FROM albums",
            )
            .map_err(|e| store_err("采集相册快照", e))?;
        let albums = s4
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                    r.get(9)?,
                    r.get(10)?,
                ))
            })
            .map_err(|e| store_err("读取相册快照", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析相册快照", e))?;

        let mut s5 = conn
            .prepare("SELECT album_id, file_id, added_at, added_by, pinned FROM album_member")
            .map_err(|e| store_err("采集相册成员快照", e))?;
        let album_member = s5
            .query_map([], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .map_err(|e| store_err("读取相册成员快照", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析相册成员快照", e))?;

        let mut s6 = conn
            .prepare(
                "SELECT id, repo_id, name, is_default, schema_version, blueprint_json, created_at, updated_at FROM blueprints",
            )
            .map_err(|e| store_err("采集蓝图快照", e))?;
        let blueprints = s6
            .query_map([], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                ))
            })
            .map_err(|e| store_err("读取蓝图快照", e))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| store_err("解析蓝图快照", e))?;

        Ok(RepoStateData {
            tags,
            file_tags,
            ratings,
            albums,
            album_member,
            blueprints,
        })
    }

    pub fn restore_ai_checkpoint_data(&mut self, data: &RepoStateData) -> HpResult<()> {
        let tx = self
            .conn()
            .unchecked_transaction()
            .map_err(|e| store_err("开启回退事务", e))?;

        tx.execute("DELETE FROM file_tags", [])
            .map_err(|e| store_err("清空文件标签", e))?;
        tx.execute("DELETE FROM tags", [])
            .map_err(|e| store_err("清空标签", e))?;
        tx.execute("DELETE FROM ratings", [])
            .map_err(|e| store_err("清空评分", e))?;
        tx.execute("DELETE FROM album_member", [])
            .map_err(|e| store_err("清空相册成员", e))?;
        tx.execute("DELETE FROM albums", [])
            .map_err(|e| store_err("清空相册", e))?;
        tx.execute("DELETE FROM blueprints", [])
            .map_err(|e| store_err("清空蓝图", e))?;

        for (id, repo_id, name, color) in &data.tags {
            tx.execute(
                "INSERT INTO tags (id, repo_id, name, color) VALUES (?1, ?2, ?3, ?4)",
                params![id, repo_id, name, color],
            )
            .map_err(|e| store_err("恢复标签", e))?;
        }
        for (file_id, tag_id, created_at) in &data.file_tags {
            tx.execute(
                "INSERT OR IGNORE INTO file_tags (file_id, tag_id, created_at)
                 VALUES (?1, ?2, ?3)",
                params![file_id, tag_id, created_at],
            )
            .map_err(|e| store_err("恢复文件标签", e))?;
        }
        for (file_id, rating, updated_at) in &data.ratings {
            tx.execute(
                "INSERT OR IGNORE INTO ratings (file_id, rating, updated_at) VALUES (?1, ?2, ?3)",
                params![file_id, rating, updated_at],
            )
            .map_err(|e| store_err("恢复评分", e))?;
        }
        for (
            id,
            repo_id,
            parent_album_id,
            name,
            kind,
            media_type,
            created_at,
            updated_at,
            sync_root_album_id,
            sync_dir_path,
            sort_order,
        ) in &data.albums
        {
            tx.execute(
                "INSERT INTO albums (id, repo_id, parent_album_id, name, kind, media_type, created_at, updated_at, sync_root_album_id, sync_dir_path, sort_order)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    id,
                    repo_id,
                    parent_album_id,
                    name,
                    kind,
                    media_type,
                    created_at,
                    updated_at,
                    sync_root_album_id,
                    sync_dir_path,
                    sort_order
                ],
            )
            .map_err(|e| store_err("恢复相册", e))?;
        }
        for (album_id, file_id, added_at, added_by, pinned) in &data.album_member {
            tx.execute(
                "INSERT OR IGNORE INTO album_member (album_id, file_id, added_at, added_by, pinned)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![album_id, file_id, added_at, added_by, pinned],
            )
            .map_err(|e| store_err("恢复相册成员", e))?;
        }
        for (
            id,
            repo_id,
            name,
            is_default,
            schema_version,
            blueprint_json,
            created_at,
            updated_at,
        ) in &data.blueprints
        {
            tx.execute(
                "INSERT INTO blueprints (id, repo_id, name, is_default, schema_version, blueprint_json, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    id,
                    repo_id,
                    name,
                    is_default,
                    schema_version,
                    blueprint_json,
                    created_at,
                    updated_at
                ],
            )
            .map_err(|e| store_err("恢复蓝图", e))?;
        }

        tx.commit().map_err(|e| store_err("提交回退事务", e))?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_and_restore_roundtrip_on_migrated_repo_db() {
        let dir = tempfile::tempdir().unwrap();
        let db_path = dir.path().join("repo.sqlite");
        let mut db = RepoDb::create(&db_path, "test-repo").unwrap();
        let snap = db.capture_ai_checkpoint_data().unwrap();
        db.restore_ai_checkpoint_data(&snap).unwrap();
    }
}
