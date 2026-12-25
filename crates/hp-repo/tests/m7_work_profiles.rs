//! 作品档案、阅读会话与自动标记取消记忆仓储测试（迁移 0023）。

use hp_core::time::now_iso;
use hp_core::{FileId, FileIndexRow, MediaType, SourceId, ThumbStatus, VerifyStatus};
use hp_repo::{NewReadingSession, RepoDb};

fn temp_repo(label: &str) -> (std::path::PathBuf, RepoDb, String, String) {
    let dir = std::env::temp_dir().join(format!(
        "hp-work-profile-{label}-{}",
        FileId::generate().as_str()
    ));
    std::fs::create_dir_all(&dir).expect("创建临时目录失败");
    let db_path = dir.join("repo.db");
    let mut db = RepoDb::create(&db_path, "作品测试仓库").expect("创建仓库库失败");
    let src_dir = dir.join("src");
    std::fs::create_dir_all(&src_dir).expect("创建源目录失败");
    let src = db
        .mount_source("repo-1", src_dir.to_str().unwrap(), None, None)
        .expect("挂载源失败");
    let file_id = FileId::generate();
    db.upsert_file(&FileIndexRow {
        id: file_id.clone(),
        source_id: SourceId::from_raw(src.id.as_str()),
        relative_path: "comic/vol1.cbz".into(),
        media_type: MediaType::Archive,
        content_hash: None,
        content_hash_algo: None,
        content_hash_algo_version: None,
        perceptual_hash: None,
        perceptual_hash_algo: None,
        perceptual_hash_algo_version: None,
        size: 1234,
        mtime: now_iso(),
        scan_time: now_iso(),
        verify_status: VerifyStatus::Ok,
        thumb_status: ThumbStatus::NotGenerated,
        missing_status: 0,
        media_info_json: None,
        width: None,
        height: None,
        marks: Vec::new(),
    })
    .expect("写入文件失败");
    (
        dir,
        db,
        src.id.as_str().to_string(),
        file_id.as_str().to_string(),
    )
}

#[test]
fn work_profile_reading_sessions_and_dismissed_marks_round_trip() {
    let (dir, mut db, src_id, file_id) = temp_repo("roundtrip");

    // 1. 档案默认不存在
    assert!(db.get_work_profile(&file_id).unwrap().is_none());

    // 2. 写入标题，再单独更新简介（保留标题）
    let p1 = db
        .upsert_work_profile(&file_id, Some("  海贼王  "), None)
        .unwrap();
    assert_eq!(p1.display_title.as_deref(), Some("海贼王"));
    assert_eq!(p1.description, None);

    let p2 = db
        .upsert_work_profile(&file_id, None, Some("热血冒险漫画"))
        .unwrap();
    assert_eq!(p2.display_title.as_deref(), Some("海贼王"));
    assert_eq!(p2.description.as_deref(), Some("热血冒险漫画"));

    // 3. 记录两次阅读会话并聚合统计
    db.record_reading_session(&NewReadingSession {
        file_id: file_id.clone(),
        kind: "manga".into(),
        chapter_key: Some("ch1".into()),
        page_index: 5,
        page_count: Some(20),
        progress: 0.25,
        duration_sec: 120,
        started_at: Some("2026-12-01T10:00:00Z".into()),
        ended_at: Some("2026-12-01T10:02:00Z".into()),
    })
    .unwrap();
    db.record_reading_session(&NewReadingSession {
        file_id: file_id.clone(),
        kind: "manga".into(),
        chapter_key: Some("ch2".into()),
        page_index: 9,
        page_count: Some(18),
        progress: 0.5,
        duration_sec: 180,
        started_at: Some("2026-12-02T10:00:00Z".into()),
        ended_at: Some("2026-12-02T10:03:00Z".into()),
    })
    .unwrap();

    let stats = db.get_reading_stats(&file_id).unwrap();
    assert_eq!(stats.read_count, 2);
    assert_eq!(stats.total_duration_sec, 300);
    assert_eq!(stats.last_chapter_key.as_deref(), Some("ch2"));
    assert_eq!(stats.last_page_index, 9);
    assert!((stats.last_progress - 0.5).abs() < 1e-6);

    // 4. 批量统计摘要
    let batch = db
        .get_reading_stats_batch(&[file_id.clone(), "missing-id".into()])
        .unwrap();
    assert_eq!(batch.len(), 1);
    assert_eq!(batch[&file_id].read_count, 2);

    // 5. 自动标记取消记忆
    assert!(!db.is_mark_dismissed(&file_id, "manga").unwrap());
    db.dismiss_file_mark(&file_id, "manga").unwrap();
    assert!(db.is_mark_dismissed(&file_id, "manga").unwrap());
    db.undismiss_file_mark(&file_id, "manga").unwrap();
    assert!(!db.is_mark_dismissed(&file_id, "manga").unwrap());

    // 5. 卸载源清点与清理涵盖三张新表
    db.dismiss_file_mark(&file_id, "manga").unwrap();
    let counts = db.source_data_counts(&src_id).unwrap();
    assert_eq!(counts.work_profiles, 1);
    assert_eq!(counts.reading_sessions, 2);
    assert_eq!(counts.mark_dismissed, 1);

    let purged = db
        .purge_source_data(&src_id, &|| false, &mut |_, _, _| {})
        .unwrap();
    assert!(!purged.cancelled);
    assert_eq!(purged.counts.work_profiles, 1);
    assert_eq!(purged.counts.reading_sessions, 2);
    assert_eq!(purged.counts.mark_dismissed, 1);

    let _ = std::fs::remove_dir_all(&dir);
}
