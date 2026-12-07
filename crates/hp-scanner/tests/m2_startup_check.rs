//! D256：启动期数据检查（数据格式归一 + 数据完整性清理）的集成测试。
//!
//! 三条最容易被写错、且错了会**悄悄删用户数据**的判据，各有一个反例用例：
//! 1. 源目录不在（离线）时一行都不许动；
//! 2. 首次发现缺失只置位、不删行（D233 的两步法）；
//! 3. 已确认缺失的行被真删，且删行后缓存按"还有没有别人要"决定去留。

use std::path::Path;

use hp_core::{FileId, FileIndexRow, MediaType, Source, SourceId, ThumbStatus, VerifyStatus};
use hp_media::ThumbnailCache;
use hp_repo::RepoDb;
use hp_scanner::{DATA_FORMAT_VERSION, normalize_data_format, sweep_missing_index_rows};

/// 建一个临时仓库 + 一个媒体源目录，返回 (临时目录, 仓库库路径, 源目录, 源)。
fn setup(tmp: &tempfile::TempDir) -> (std::path::PathBuf, std::path::PathBuf, Source) {
    let source_dir = tmp.path().join("photos");
    std::fs::create_dir_all(&source_dir).expect("建源目录");
    let repo_path = tmp.path().join("repo.sqlite3");
    let mut db = RepoDb::create(&repo_path, "启动检查测试").expect("建库");
    let source = db
        .mount_source("repo-1", source_dir.to_str().unwrap(), None, None)
        .expect("挂载源");
    (repo_path, source_dir, source)
}

/// 写一行最小索引（图片）。`missing` 非 0 表示"上一轮已确认缺失"。
fn put_file(db: &mut RepoDb, source: &Source, rel: &str, hash: &str, missing: i64) {
    let row = FileIndexRow {
        id: FileId::from_raw(format!("file-{rel}")),
        source_id: SourceId::from_raw(source.id.as_str()),
        relative_path: rel.to_string(),
        media_type: MediaType::Image,
        marks: Vec::new(),
        content_hash: Some(hash.to_string()),
        content_hash_algo: Some("BLAKE3".into()),
        content_hash_algo_version: Some(1),
        perceptual_hash: Some("0123456789abcdef".into()),
        perceptual_hash_algo: Some("dHash".into()),
        perceptual_hash_algo_version: Some(1),
        size: 1,
        mtime: "1700000000000000000".into(),
        scan_time: "2026-01-01T00:00:00Z".into(),
        verify_status: VerifyStatus::Ok,
        thumb_status: ThumbStatus::Generated,
        missing_status: missing,
        media_info_json: None,
        width: Some(8),
        height: Some(8),
    };
    db.upsert_file(&row).expect("写索引行");
}

/// 同上，但显式指定 `mtime`（造"旧口径时间文本"的行）。
fn put_file_with_mtime(db: &mut RepoDb, source: &Source, rel: &str, mtime: &str) {
    let row = FileIndexRow {
        id: FileId::from_raw(format!("file-{rel}")),
        source_id: SourceId::from_raw(source.id.as_str()),
        relative_path: rel.to_string(),
        media_type: MediaType::Image,
        marks: Vec::new(),
        content_hash: Some("9".repeat(64)),
        content_hash_algo: Some("BLAKE3".into()),
        content_hash_algo_version: Some(1),
        perceptual_hash: Some("0123456789abcdef".into()),
        perceptual_hash_algo: Some("dHash".into()),
        perceptual_hash_algo_version: Some(1),
        size: 1,
        mtime: mtime.to_string(),
        scan_time: "2026-01-01T00:00:00Z".into(),
        verify_status: VerifyStatus::Ok,
        thumb_status: ThumbStatus::Generated,
        missing_status: 0,
        media_info_json: None,
        width: Some(8),
        height: Some(8),
    };
    db.upsert_file(&row).expect("写索引行");
}

/// 源**离线**（移动硬盘拔掉 / 网络盘没连）：库里每一行都"不存在"，
/// 但这不是"文件被删了"。整源跳过，一行都不许动。
///
/// **判据是「父目录还在不在」（D258）**：源挂在 `<tmp>/gone/photos`，
/// 而 `<tmp>/gone` 整个被删 ⇒ **父目录也不在** ⇒ 离线。
/// （源目录被删但父目录还在 = "路径被删除"，那是另一条路，见
/// `m2_source_root_state.rs` 的 `deleted_source_root_marks_rows_missing_but_keeps_them`。）
#[test]
fn offline_source_is_skipped_entirely() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let source_dir = tmp.path().join("gone").join("photos");
    std::fs::create_dir_all(&source_dir).expect("建源目录");
    let repo_path = tmp.path().join("repo.sqlite3");
    let mut db = RepoDb::create(&repo_path, "启动检查测试").expect("建库");
    let source = db
        .mount_source("repo-1", source_dir.to_str().unwrap(), None, None)
        .expect("挂载源");
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "gone.png", &"a".repeat(64), 0);
        put_file(&mut db, &source, "gone2.png", &"b".repeat(64), 1);
    }
    // 父目录整个消失 ⇒ 源离线。
    std::fs::remove_dir_all(tmp.path().join("gone")).expect("移除父目录");

    let report = sweep_missing_index_rows("repo-1", &repo_path, None).expect("完整性检查");
    assert_eq!(report.sources_checked, 0, "离线源不计入已检查");
    assert_eq!(report.sources_skipped, 1);
    assert_eq!(report.sources_deleted, 0, "离线不是路径被删");
    assert_eq!((report.marked, report.removed), (0, 0));

    let db = RepoDb::open(&repo_path).expect("再开库");
    assert!(
        db.get_file("file-gone.png").expect("读").is_some(),
        "离线不删行"
    );
    let row = db.get_file("file-gone2.png").expect("读").expect("行还在");
    assert_eq!(row.missing_status, 1, "离线也不改缺失位");
}

#[test]
fn first_missing_is_only_marked_then_removed_on_the_next_pass() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, source_dir, source) = setup(&tmp);
    let live = source_dir.join("keep.png");
    std::fs::write(&live, b"png").expect("写文件");
    std::fs::write(source_dir.join("goes.png"), b"png").expect("写文件");
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "keep.png", &"c".repeat(64), 0);
        put_file(&mut db, &source, "goes.png", &"d".repeat(64), 0);
    }
    // 文件在应用关闭期间被删掉。
    std::fs::remove_file(source_dir.join("goes.png")).expect("删文件");

    // 第一遍：只置位，不删行（启动时没有"完整遍历"这层保证）。
    let first = sweep_missing_index_rows("repo-1", &repo_path, None).expect("第一遍");
    assert_eq!((first.marked, first.removed), (1, 0));
    {
        let db = RepoDb::open(&repo_path).expect("开库");
        let row = db.get_file("file-goes.png").expect("读").expect("行还在");
        assert_eq!(row.missing_status, 1);
        assert_eq!(row.verify_status, VerifyStatus::Missing);
    }

    // 第二遍：仍然不在 → 真删；同目录的 keep.png 不受波及。
    let second = sweep_missing_index_rows("repo-1", &repo_path, None).expect("第二遍");
    assert_eq!((second.marked, second.removed), (0, 1));
    let db = RepoDb::open(&repo_path).expect("开库");
    assert!(
        db.get_file("file-goes.png").expect("读").is_none(),
        "已确认缺失的行被清掉"
    );
    assert!(
        db.get_file("file-keep.png").expect("读").is_some(),
        "别的行不动"
    );
}

#[test]
fn removed_rows_drop_their_cache_only_when_nothing_else_uses_the_hash() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, source_dir, source) = setup(&tmp);
    let thumb_root = tmp.path().join("thumbs");
    let cache = ThumbnailCache::new(&thumb_root);
    let shared = "e".repeat(64);
    let only_one = "f".repeat(64);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        // 两个路径共享同一内容哈希（同一张图的不同副本）。
        put_file(&mut db, &source, "shared-a.png", &shared, 1);
        put_file(&mut db, &source, "shared-b.png", &shared, 0);
        put_file(&mut db, &source, "lonely.png", &only_one, 1);
    }
    std::fs::write(source_dir.join("shared-b.png"), b"png").expect("写文件");
    cache.ensure_dir().expect("建缓存目录");
    for hash in [&shared, &only_one] {
        cache.ensure_dir_for(hash).expect("建分片目录");
        std::fs::write(cache.path_for_image(hash), b"thumb").expect("写缓存");
    }

    let report = sweep_missing_index_rows("repo-1", &repo_path, Some(&cache)).expect("清理");
    assert_eq!(report.removed, 2);
    assert!(
        cache.path_for_image(&shared).exists(),
        "同哈希仍有可见副本 → 缓存必须留着"
    );
    assert!(
        !cache.path_for_image(&only_one).exists(),
        "没人再要这份内容 → 缓存清掉"
    );
}

#[test]
fn format_version_is_stamped_only_after_a_successful_normalization() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, _source_dir, source) = setup(&tmp);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "a.png", &"1".repeat(64), 0);
        db.upsert_color_ref(
            "file-a.png",
            &serde_json::json!({"colors": ["#ffffff"]}).to_string(),
        )
        .expect("写 v1 色板");
    }

    let report = normalize_data_format(&repo_path).expect("格式归一");
    assert!(report.normalized, "没有版本戳的库必须归一一次");
    assert_eq!(report.previous_version, None);
    assert!(report.errors.is_empty(), "步骤全成功: {:?}", report.errors);
    assert_eq!(report.palettes, 1, "v1 色板缓存被丢弃（v2 的那份还在）");

    let db = RepoDb::open(&repo_path).expect("开库");
    assert_eq!(
        db.data_format_version().expect("读版本"),
        Some(DATA_FORMAT_VERSION)
    );
    // 第二次：版本已是最新 → 整段跳过（不再扫表）。
    let again = normalize_data_format(&repo_path).expect("再归一");
    assert!(!again.normalized);
    assert_eq!(again.changed_rows(), 0);
}

#[test]
fn locked_palette_survives_a_format_change() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, _source_dir, source) = setup(&tmp);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "a.png", &"2".repeat(64), 0);
        // 锁定色值是**用户的判定权**（D82）：形状再旧也不许删。
        db.upsert_color_ref(
            "file-a.png",
            &serde_json::json!({"colors": ["#123456"], "locked": true}).to_string(),
        )
        .expect("写锁定色板");
    }
    let report = normalize_data_format(&repo_path).expect("格式归一");
    assert_eq!(report.palettes, 0, "锁定行不计入待清理");
    let db = RepoDb::open(&repo_path).expect("开库");
    assert!(
        db.get_color_ref("file-a.png").expect("读").is_some(),
        "锁定色板必须原样保留"
    );
}

#[test]
fn rfc3339_mtimes_are_converted_to_epoch_nanos() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, _source_dir, source) = setup(&tmp);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        // 旧口径的时间文本：早期实现写的是 RFC 3339，现在的口径是 epoch 纳秒整数。
        put_file(&mut db, &source, "a.png", &"3".repeat(64), 0);
        put_file_with_mtime(&mut db, &source, "old.png", "2026-01-01T00:00:00Z");
    }
    let report = normalize_data_format(&repo_path).expect("格式归一");
    assert_eq!(report.mtimes, 1, "旧口径的 mtime 被改写");
    let db = RepoDb::open(&repo_path).expect("开库");
    let row = db.get_file("file-old.png").expect("读").expect("行在");
    assert_eq!(row.mtime, "1767225600000000000");
    let fresh = db.get_file("file-a.png").expect("读").expect("行在");
    assert_eq!(fresh.mtime, "1700000000000000000", "已是纳秒的行保持不变");
}

/// 让编译器盯住"源目录存在但一个文件都没有"这条边界：不该误删任何行。
#[test]
fn empty_source_directory_does_not_delete_rows_that_were_never_confirmed_missing() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, source_dir, source) = setup(&tmp);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "maybe.png", &"4".repeat(64), 0);
    }
    assert!(Path::new(&source_dir).is_dir());
    let report = sweep_missing_index_rows("repo-1", &repo_path, None).expect("检查");
    assert_eq!(report.marked, 1);
    assert_eq!(report.removed, 0, "首次发现只置位");
}
