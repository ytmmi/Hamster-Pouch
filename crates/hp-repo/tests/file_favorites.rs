//! 仓库库文件收藏仓储（迁移 0024）集成测试。

use hp_core::{FileId, FileIndexRow, MediaType, SourceId, ThumbStatus, VerifyStatus};
use hp_repo::RepoDb;

fn make_audio(id: &str, source_id: &SourceId, name: &str) -> FileIndexRow {
    FileIndexRow {
        id: FileId::from_raw(id.to_string()),
        source_id: source_id.clone(),
        relative_path: name.to_string(),
        media_type: MediaType::Audio,
        marks: Vec::new(),
        content_hash: Some(format!("hash-{id}")),
        content_hash_algo: Some("blake3".into()),
        content_hash_algo_version: Some(1),
        perceptual_hash: None,
        perceptual_hash_algo: None,
        perceptual_hash_algo_version: None,
        size: 1024,
        mtime: "1700000000000000000".into(),
        width: None,
        height: None,
        scan_time: "2026-12-25T00:00:00Z".into(),
        verify_status: VerifyStatus::Ok,
        thumb_status: ThumbStatus::NotGenerated,
        missing_status: 0,
        media_info_json: None,
    }
}

#[test]
fn favorites_crud_batch_and_cascade() {
    let dir = tempfile::tempdir().expect("创建临时目录失败");
    let mut db = RepoDb::create(dir.path().join("repo.sqlite3"), "音乐测试库").expect("建库失败");
    assert_eq!(db.schema_version().expect("读版本失败"), 24);

    let src = db
        .mount_source("r1", "D:/music", Some("音乐"), None)
        .expect("挂载源失败");
    let f1 = make_audio("f1", &src.id, "track1.mp3");
    let f2 = make_audio("f2", &src.id, "track2.mp3");
    db.upsert_file(&f1).expect("写 f1 失败");
    db.upsert_file(&f2).expect("写 f2 失败");

    assert!(!db.is_file_favorited("f1").expect("查收藏失败"));
    assert!(db.list_favorite_file_ids().expect("列收藏失败").is_empty());

    // 收藏不存在的文件应报错。
    assert!(db.set_file_favorite("missing", true).is_err());

    // 添加收藏且幂等。
    assert!(db.set_file_favorite("f1", true).expect("添加收藏失败"));
    assert!(db.set_file_favorite("f1", true).expect("重复收藏应幂等"));
    assert!(db.is_file_favorited("f1").expect("查收藏失败"));
    assert_eq!(db.list_favorite_file_ids().expect("列收藏失败"), vec!["f1"]);

    // 批量添加（f1 已存在，仅新增 f2）。
    let added = db
        .set_files_favorite_batch(&["f1".into(), "f2".into(), "missing".into()], true)
        .expect("批量收藏失败");
    assert_eq!(added, 1);

    let subset = db
        .favorite_file_ids_in(&["f1".into(), "f2".into(), "f3".into()])
        .expect("批量查询失败");
    assert_eq!(subset.len(), 2);
    assert!(subset.contains("f1"));
    assert!(subset.contains("f2"));

    // 取消收藏。
    assert!(!db.set_file_favorite("f1", false).expect("取消收藏失败"));
    assert!(!db.is_file_favorited("f1").expect("查收藏失败"));

    // 批量取消。
    let removed = db
        .set_files_favorite_batch(&["f1".into(), "f2".into()], false)
        .expect("批量取消失败");
    assert_eq!(removed, 1);
    assert!(db.list_favorite_file_ids().expect("列收藏失败").is_empty());

    // 卸载源时应清点并清理 file_favorites。
    db.set_file_favorite("f1", true).expect("重新收藏失败");
    let counts = db.source_data_counts(src.id.as_str()).expect("清点失败");
    assert_eq!(counts.favorites, 1);
    let purged = db
        .purge_source_data(src.id.as_str(), &|| false, &mut |_, _, _| {})
        .expect("卸载源失败");
    assert_eq!(purged.counts.favorites, 1);
    assert!(db.list_favorite_file_ids().expect("列收藏失败").is_empty());
}
