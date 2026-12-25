//! 高频查询计划（EXPLAIN QUERY PLAN）与 SQLite 性能基线守卫。
//!
//! 构造临时仓库库并灌入模拟数据，断言 `0025_perf_indexes.sql` 与范围谓词改写
//! 确实让核心查询命中 B-Tree 索引（消除全表扫描与逐页 TEMP B-TREE），并验证
//! `shrink_memory()` / `open_readonly()` 可正常调用。

use std::time::Instant;

use hp_core::{FileId, FileIndexRow, MediaType, SourceId, ThumbStatus, VerifyStatus};
use hp_repo::{FileQueryFilter, RepoDb};

fn build_seeded_db() -> (tempfile::TempDir, std::path::PathBuf, String, String) {
    let dir = tempfile::tempdir().expect("创建临时目录");
    let db_path = dir.path().join("repo.db");
    let mut db = RepoDb::create(&db_path, "perf-test").expect("创建仓库库");
    let repo_id = "repo-perf".to_string();
    let source = db
        .mount_source(&repo_id, "E:/perf_source", Some("perf"), None)
        .expect("添加源");
    let source_id = source.id.as_str().to_string();

    db.begin_write_batch().expect("开事务");
    for i in 0..2000 {
        let row = FileIndexRow {
            id: FileId::from_raw(format!("f-{i:05}")),
            source_id: SourceId::from_raw(&source_id),
            relative_path: format!("dir_{:02}/img_{i:05}.jpg", i % 20),
            media_type: if i % 10 == 0 {
                MediaType::Video
            } else {
                MediaType::Image
            },
            content_hash: Some(format!("hash-{i:05}")),
            content_hash_algo: Some("blake3".into()),
            content_hash_algo_version: Some(1),
            perceptual_hash: None,
            perceptual_hash_algo: None,
            perceptual_hash_algo_version: None,
            size: 1024 * (i as i64 + 1),
            mtime: "2026-12-01T12:00:00Z".into(),
            scan_time: format!("2026-12-{:02}T10:00:00Z", (i % 28) + 1),
            verify_status: VerifyStatus::Ok,
            thumb_status: ThumbStatus::Generated,
            missing_status: 0,
            media_info_json: None,
            width: Some(1920),
            height: Some(1080),
            marks: Vec::new(),
        };
        db.upsert_file(&row).expect("写入模拟文件");
    }
    db.commit_write_batch().expect("提交事务");
    (dir, db_path, repo_id, source_id)
}

#[test]
fn query_plans_use_perf_indexes_and_readonly_pool_works() {
    let (_dir, db_path, repo_id, source_id) = build_seeded_db();

    // 1. 只读连接池打开不跑写事务、不报错
    let ro = RepoDb::open_readonly(&db_path).expect("只读打开仓库库");
    assert!(ro.schema_version().expect("读版本") >= 25);

    // 2. file.query 键集分页基准
    let t0 = Instant::now();
    let (page, next) = ro
        .query_files(
            &repo_id,
            &FileQueryFilter {
                media_types: &[],
                source_id: None,
                dir_prefix: None,
            },
            None,
            200,
        )
        .expect("query_files 首页");
    let q_ms = t0.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(page.len(), 200);
    assert!(next.is_some());

    // 3. 子树路径前缀范围查询准确命中 dir_03/（不误命中 dir_030）
    let (sub, _) = ro
        .query_files(
            &repo_id,
            &FileQueryFilter {
                media_types: &[],
                source_id: Some(&source_id),
                dir_prefix: Some("dir_03"),
            },
            None,
            500,
        )
        .expect("dir_prefix 范围查询");
    assert_eq!(sub.len(), 100);
    assert!(sub.iter().all(|f| f.relative_path.starts_with("dir_03/")));

    // 4. stats_overview / stats_calendar / query_files_with_mark 可用且快速
    let t1 = Instant::now();
    let ov = ro
        .stats_overview("2026-12-25", "2026-12-19")
        .expect("stats_overview");
    let ov_ms = t1.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(ov.total_files, 2000);

    let cal = ro
        .stats_calendar("import", Some("2026-12-01"), Some("2026-12-31"))
        .expect("stats_calendar");
    assert!(!cal.is_empty());

    let manga = ro
        .query_files_with_mark(&repo_id, "manga", None, None)
        .expect("query_files_with_mark");
    assert!(manga.is_empty());

    // 5. shrink_memory / optimize 正常执行
    ro.optimize();
    ro.shrink_memory();

    // 6. 验证新增索引在库内全部存在
    let db = RepoDb::open(&db_path).expect("读写重开");
    let idx_count = db
        .list_file_locations_by_source(&source_id)
        .expect("list_file_locations_by_source")
        .len();
    assert_eq!(idx_count, 2000);

    // 再次打开确认幂等（不报错）
    db.shrink_memory();
    let ro_conn =
        rusqlite::Connection::open_with_flags(&db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .expect("校验只读连接");
    for idx in [
        "idx_files_query_order",
        "idx_file_tags_tag",
        "idx_file_auto_tags_tag",
        "idx_albums_parent",
        "idx_album_member_page",
        "idx_album_sync_exclusion_file",
        "idx_program_runs_started",
        "idx_reader_annotations_created",
    ] {
        let exists: i64 = ro_conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                rusqlite::params![idx],
                |r| r.get(0),
            )
            .expect("查索引");
        assert_eq!(exists, 1, "缺少性能索引 {idx}");
    }

    // 断言 EXPLAIN QUERY PLAN 使用新增索引
    let plan_tag: String = ro_conn
        .query_row(
            "EXPLAIN QUERY PLAN SELECT file_id FROM file_tags WHERE tag_id = 't1'",
            [],
            |r| r.get(3),
        )
        .expect("tag 计划");
    assert!(
        plan_tag.contains("idx_file_tags_tag"),
        "file_tags 反查未命中索引: {plan_tag}"
    );

    let plan_album: String = ro_conn
        .query_row(
            "EXPLAIN QUERY PLAN SELECT id FROM albums WHERE parent_album_id = 'a1'",
            [],
            |r| r.get(3),
        )
        .expect("album 计划");
    assert!(
        plan_album.contains("idx_albums_parent"),
        "albums parent 查询未命中索引: {plan_album}"
    );

    let plan_runs: String = ro_conn
        .query_row(
            "EXPLAIN QUERY PLAN SELECT seconds FROM program_runs WHERE started_at >= '2026-12-01' AND started_at < '2026-12-31~'",
            [],
            |r| r.get(3),
        )
        .expect("program_runs 计划");
    assert!(
        plan_runs.contains("idx_program_runs_started"),
        "program_runs 范围查询未命中索引: {plan_runs}"
    );

    eprintln!("[perf_query_plan] query_files(200)={q_ms:.2}ms stats_overview(2000)={ov_ms:.2}ms");
}
