//! D244 / 缺陷 0051：相册**子树**的可见成员（父相册 = 整棵子树的成员之并）。
//!
//! 与 `crates/hp-repo/tests/m3_album_members_paging.rs` 的子树用例同口径：那边测 SQL
//! 分页/计数，这边测 `hp-album` 的全量路径（`visible_members`，在 Rust 侧逐行过滤）。
//! 两处任一漏改，界面就会出现"列表有、计数没有"（或相反）。

use hp_album::AlbumService;
use hp_core::{
    AddedBy, AlbumKind, FileId, FileIndexRow, MediaType, SourceId, ThumbStatus, VerifyStatus,
};
use hp_repo::RepoDb;

fn temp_db(tag: &str) -> RepoDb {
    let path = tempfile::tempdir()
        .expect("创建临时目录失败")
        .keep()
        .join(format!("{tag}.sqlite3"));
    RepoDb::create(&path, "仓库").expect("创建仓库失败")
}

fn seed_file(db: &mut RepoDb, source_id: &SourceId, rel: &str, media_type: MediaType) -> FileId {
    let id = FileId::generate();
    let row = FileIndexRow {
        id: id.clone(),
        source_id: source_id.clone(),
        relative_path: rel.to_string(),
        media_type,
        marks: Vec::new(),
        content_hash: Some(format!("hash-{rel}")),
        content_hash_algo: Some("BLAKE3".to_string()),
        content_hash_algo_version: Some(1),
        perceptual_hash: None,
        perceptual_hash_algo: None,
        perceptual_hash_algo_version: None,
        size: 1,
        mtime: "1".to_string(),
        width: None,
        height: None,
        scan_time: "t".to_string(),
        verify_status: VerifyStatus::Ok,
        thumb_status: ThumbStatus::NotGenerated,
        missing_status: 0,
        media_info_json: None,
    };
    db.upsert_file(&row).expect("写入文件索引失败");
    id
}

/// D244 / 缺陷 0051：`visible_members` 也按**子树**聚合（与 SQL 侧同一口径）。
///
/// 这条走的是全量路径（`hp-album` 在 Rust 侧逐行过滤离线源 / 排除子树 / 缺失状态），
/// 与 `query_album_members_page` 的递归 CTE 是同一件事的两种实现——两处任一漏改，
/// 界面上就会出现"列表有、计数没有"（或相反）。
#[test]
fn visible_members_include_child_album_members_once() {
    let mut db = temp_db("m3_visible_subtree");
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");
    let parent = db
        .create_album("repo-1", "父", AlbumKind::Fixed, None, None)
        .expect("创建相册失败");
    let child = db
        .create_album(
            "repo-1",
            "子",
            AlbumKind::Fixed,
            None,
            Some(parent.id.as_str()),
        )
        .expect("创建子相册失败");
    let only_child = seed_file(&mut db, &s.id, "a.jpg", MediaType::Image);
    let shared = seed_file(&mut db, &s.id, "b.jpg", MediaType::Image);
    db.add_album_member(parent.id.as_str(), shared.as_str(), AddedBy::User, false)
        .expect("加成员失败");
    for f in [&only_child, &shared] {
        db.add_album_member(child.id.as_str(), f.as_str(), AddedBy::User, false)
            .expect("加成员失败");
    }

    let visible = AlbumService::visible_members(&db, parent.id.as_str()).expect("查询可见成员失败");
    let mut rels: Vec<String> = visible.into_iter().map(|f| f.relative_path).collect();
    rels.sort();
    assert_eq!(
        rels,
        vec!["a.jpg".to_string(), "b.jpg".to_string()],
        "父相册必须含子相册的成员，同属父子两个相册的文件只出现一次"
    );
}

/// D244：在父相册里「移出」一个其实挂在子相册上的成员，必须真的删掉那条成员行。
///
/// 父相册的可见成员现在是整棵子树的并集——用户在父相册里看到它、就在父相册里移出它。
/// 只在 `album_id` 上删会得到 `removed = 0`，而条目原样留在列表里：那是「按钮没反应」。
#[test]
fn removing_subtree_member_from_parent_hits_its_owner() {
    let mut db = temp_db("m3_subtree_remove");
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");
    let parent = db
        .create_album("repo-1", "父", AlbumKind::Fixed, None, None)
        .expect("创建相册失败");
    let child = db
        .create_album(
            "repo-1",
            "子",
            AlbumKind::Fixed,
            None,
            Some(parent.id.as_str()),
        )
        .expect("创建子相册失败");
    let f = seed_file(&mut db, &s.id, "a.jpg", MediaType::Image);
    db.add_album_member(child.id.as_str(), f.as_str(), AddedBy::User, false)
        .expect("加成员失败");

    let removed =
        AlbumService::remove_members(&mut db, parent.id.as_str(), &[f.as_str().to_string()])
            .expect("移出失败");
    assert_eq!(
        removed, 1,
        "父相册里看得见的成员必须真的被移出（哪怕它挂在子相册上）"
    );
    assert_eq!(
        db.count_album_members(child.id.as_str()).expect("统计失败"),
        0,
        "成员行从它真正所属的子相册上删掉"
    );
    assert!(
        AlbumService::visible_members(&db, parent.id.as_str())
            .expect("查询可见成员失败")
            .is_empty(),
        "移出后父相册（子树）不得再看到它"
    );
}
