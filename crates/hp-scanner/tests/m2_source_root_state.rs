//! D258：媒体源**路径三态**的验收测试（在线 / 路径被删除 / 源离线）。
//!
//! 覆盖五条最容易被写错、且错了会**悄悄留着陈旧索引**或**误删用户数据**的判据：
//!
//! 1. 源根目录**被删除**（父目录还在）⇒ 索引行被**置缺失位**，但**一行都不删**
//!    （文件很可能只是搬走了，用户可以「重新定位源路径」）；
//! 2. 源根目录**离线**（父目录也不在）⇒ 整源跳过，一行都不动；
//! 3. 扫描遇到被删除的根目录时**不报错**，而是走同一条置位路径；
//! 4. 重新定位后，扫描的移动识别把行接回**原 id**（标签 / 评分 / 相册成员因此不丢）；
//! 5. **重新定位后，启动检查不得删行**——「根目录被删」这一档与「文件确实没了」
//!    必须分开，否则启动检查会抢在移动识别之前把用户数据删掉。

use std::path::Path;

use hp_core::{FileId, FileIndexRow, MediaType, Source, SourceId, ThumbStatus, VerifyStatus};
use hp_repo::RepoDb;
use hp_scanner::{
    MISSING_STATUS_ROOT_DELETED, ScanOptions, ScanProgress, Scanner, sweep_missing_index_rows,
};

/// 建一个临时仓库 + 一个媒体源目录，返回 (临时目录, 仓库库路径, 源目录, 源)。
fn setup(tmp: &tempfile::TempDir) -> (std::path::PathBuf, std::path::PathBuf, Source) {
    let source_dir = tmp.path().join("photos");
    std::fs::create_dir_all(&source_dir).expect("建源目录");
    let repo_path = tmp.path().join("repo.sqlite3");
    let mut db = RepoDb::create(&repo_path, "路径三态测试").expect("建库");
    let source = db
        .mount_source("repo-1", source_dir.to_str().unwrap(), None, None)
        .expect("挂载源");
    (repo_path, source_dir, source)
}

/// 写一行最小索引（图片）。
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

/// 跑一次扫描。
fn scan(
    db: &mut RepoDb,
    source: &Source,
    full: bool,
) -> hp_core::HpResult<hp_scanner::ScanOutcome> {
    let scanner = Scanner::new();
    let options = ScanOptions {
        full,
        ..ScanOptions::default()
    };
    let mut progress = |_p: &ScanProgress| {};
    scanner.scan_source(db, source, &options, &mut progress)
}

/// ① 路径被删除 ⇒ 置位、**不删行**。
#[test]
fn deleted_source_root_marks_rows_missing_but_keeps_them() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, source_dir, source) = setup(&tmp);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "a.png", &"a".repeat(64), 0);
        put_file(&mut db, &source, "b.png", &"b".repeat(64), 0);
    }
    // 源根目录被删除，但**父目录还在**（tmp.path() 仍在）。
    std::fs::remove_dir_all(&source_dir).expect("删除源目录");

    let report = sweep_missing_index_rows("repo-1", &repo_path, None).expect("完整性检查");
    assert_eq!(report.sources_deleted, 1, "被删除的源要被单独计数");
    assert_eq!(report.sources_skipped, 0, "被删除不等于离线");
    assert_eq!(
        (report.marked, report.removed),
        (2, 0),
        "置位 2 行、**不删任何行**"
    );

    let db = RepoDb::open(&repo_path).expect("再开库");
    for rel in ["a.png", "b.png"] {
        let row = db
            .get_file(&format!("file-{rel}"))
            .expect("读")
            .expect("行还在");
        assert_eq!(
            row.missing_status, MISSING_STATUS_ROOT_DELETED,
            "{rel} 应被置为「根目录已删除」这一档"
        );
        assert_eq!(row.verify_status, VerifyStatus::Missing);
    }
}

/// ② 源离线 ⇒ 整源跳过，一行都不动。
#[test]
fn offline_source_root_is_skipped_entirely() {
    let tmp = tempfile::tempdir().expect("临时目录");
    // 源挂在 `<tmp>/gone/photos`，而 `<tmp>/gone` 稍后被整个删掉 ⇒ 父目录也不在。
    let source_dir = tmp.path().join("gone").join("photos");
    std::fs::create_dir_all(&source_dir).expect("建源目录");
    let repo_path = tmp.path().join("repo.sqlite3");
    let mut db = RepoDb::create(&repo_path, "离线测试").expect("建库");
    let source = db
        .mount_source("repo-1", source_dir.to_str().unwrap(), None, None)
        .expect("挂载源");
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "a.png", &"a".repeat(64), 0);
    }
    // 父目录整个消失 ⇒ 源离线（移动盘没插 / 网络盘没连）。
    std::fs::remove_dir_all(tmp.path().join("gone")).expect("删除父目录");

    let report = sweep_missing_index_rows("repo-1", &repo_path, None).expect("完整性检查");
    assert_eq!(report.sources_deleted, 0);
    assert_eq!(report.sources_skipped, 1, "离线源要计入跳过");
    assert_eq!((report.marked, report.removed), (0, 0), "离线源一行都不动");

    let db = RepoDb::open(&repo_path).expect("再开库");
    let row = db.get_file("file-a.png").expect("读").expect("行还在");
    assert_eq!(row.missing_status, 0, "离线不改缺失位");
}

/// ③ 扫描遇到被删除的根目录：不报错，走同一条置位路径。
#[test]
fn scan_on_deleted_root_marks_missing_without_erroring() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, source_dir, source) = setup(&tmp);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "a.png", &"a".repeat(64), 0);
    }
    std::fs::remove_dir_all(&source_dir).expect("删除源目录");

    let mut db = RepoDb::open(&repo_path).expect("开库");
    let outcome = scan(&mut db, &source, false).expect("扫描不应报错：路径被删不是错误");
    assert!(outcome.root_missing, "结果要如实报告「源根目录被删除」");
    assert_eq!(outcome.missing, 1, "那一行被置为缺失");

    let row = db.get_file("file-a.png").expect("读").expect("行还在");
    assert_eq!(row.missing_status, MISSING_STATUS_ROOT_DELETED);
}

/// ④ 重新定位后，移动识别把行接回**原 id**（行从未被删过，因此用户数据都在）。
#[test]
fn relocate_then_scan_reclaims_the_same_row_by_move_detection() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, source_dir, source) = setup(&tmp);
    let moved_dir = tmp.path().join("moved");
    std::fs::create_dir_all(&moved_dir).expect("建新目录");
    let content = b"same content bytes";
    std::fs::write(source_dir.join("a.png"), content).expect("写文件");

    // 先扫一遍，让库里存的是**真实内容哈希**（移动识别靠它认人）。
    let mut db = RepoDb::open(&repo_path).expect("开库");
    scan(&mut db, &source, true).expect("首次扫描失败");
    let original_id = db
        .list_files_by_source(source.id.as_str())
        .expect("读源文件列表")
        .into_iter()
        .find(|row| row.relative_path == "a.png")
        .expect("首扫应建出一行")
        .id;

    // 源根目录被删除，文件搬到新目录下的**另一个相对路径**。
    std::fs::remove_dir_all(&source_dir).expect("删除源目录");
    std::fs::create_dir_all(moved_dir.join("sub")).expect("建子目录");
    std::fs::write(moved_dir.join("sub").join("a.png"), content).expect("写新位置文件");

    // 重新定位：源指向新目录。
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        db.relocate_source(source.id.as_str(), moved_dir.to_str().unwrap())
            .expect("重新定位失败");
    }

    // 重新定位后必须**重读源**（扫描器用的是源记录里的路径，不是内存里那份旧的）。
    let mut db = RepoDb::open(&repo_path).expect("开库");
    let relocated = db
        .get_source(source.id.as_str())
        .expect("读源")
        .expect("源在");
    let outcome = scan(&mut db, &relocated, true).expect("重新定位后的扫描失败");
    assert!(!outcome.root_missing, "重新定位后源是可用的");
    assert_eq!(outcome.indexed, 2, "文件与直接含图目录 sub 被扫到");

    // 行还在，且是**原来那一行**（id 不变 → 标签 / 评分 / 相册成员都还在）。
    let row = db
        .get_file(original_id.as_str())
        .expect("读")
        .expect("原行仍在");
    assert_eq!(row.relative_path, "sub/a.png", "路径已更新到新位置");
    assert_eq!(
        row.missing_status, 0,
        "重新可见 ⇒ 缺失标记必须被清掉，否则界面仍然点不开"
    );
}

/// ⑤ **重新定位后，启动检查不得删行**（D258 的核心回归）。
///
/// 这条钉住的是一次**真实踩到**的坑：把「根目录被删」与「文件确实没了」混成同一档时，
/// 重新定位后的第一次开仓会让启动检查把那 256 行连同相册成员与评分一起删掉——
/// 移动识别根本没机会把它们接回原 id。
#[test]
fn startup_check_never_deletes_rows_marked_as_root_deleted() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, source_dir, source) = setup(&tmp);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "a.png", &"a".repeat(64), 0);
    }
    // 源根目录被删除 → 第一遍置位（2 档）。
    std::fs::remove_dir_all(&source_dir).expect("删除源目录");
    let first = sweep_missing_index_rows("repo-1", &repo_path, None).expect("第一遍");
    assert_eq!((first.marked, first.removed), (1, 0));

    // **第二遍仍然不许删**：这一档的语义是"文件可能只是搬走了"，
    // 启动检查只 stat、不遍历，没有资格下"确实没了"的结论。
    let second = sweep_missing_index_rows("repo-1", &repo_path, None).expect("第二遍");
    assert_eq!(
        (second.marked, second.removed),
        (0, 0),
        "启动检查不得删「根目录已删除」这一档的行"
    );
    let db = RepoDb::open(&repo_path).expect("再开库");
    assert!(
        db.get_file("file-a.png").expect("读").is_some(),
        "行必须还在（用户数据不丢）"
    );
}

/// ⑥ 「根目录已删除」这一档由**完整遍历**升级成「确实没了」，再下一轮才真删。
#[test]
fn a_full_scan_upgrades_root_deleted_rows_then_deletes_them_next_round() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, source_dir, source) = setup(&tmp);
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        put_file(&mut db, &source, "a.png", &"a".repeat(64), 0);
    }
    std::fs::remove_dir_all(&source_dir).expect("删除源目录");
    sweep_missing_index_rows("repo-1", &repo_path, None).expect("置位");

    // 重新定位到一个**空的**目录（文件真的没了）：扫描是完整遍历，有资格下结论。
    let empty_dir = tmp.path().join("empty");
    std::fs::create_dir_all(&empty_dir).expect("建目录");
    {
        let mut db = RepoDb::open(&repo_path).expect("开库");
        db.relocate_source(source.id.as_str(), empty_dir.to_str().unwrap())
            .expect("重新定位失败");
    }
    let mut db = RepoDb::open(&repo_path).expect("开库");
    let relocated = db
        .get_source(source.id.as_str())
        .expect("读源")
        .expect("源在");
    let outcome = scan(&mut db, &relocated, true).expect("扫描失败");
    assert_eq!(outcome.removed, 0, "第一轮完整遍历只升级档位，**不删**");
    let row = db.get_file("file-a.png").expect("读").expect("行还在");
    assert_eq!(row.missing_status, 1, "2 档升级成 1 档（确实没了）");

    // 再来一轮完整遍历：仍然不在 → 真删。
    let outcome = scan(&mut db, &relocated, true).expect("第二轮扫描失败");
    assert_eq!(outcome.removed, 1, "确认仍不在才真删（D233 两步法）");
    assert!(db.get_file("file-a.png").expect("读").is_none(), "行被清掉");
}

/// ⑦ 重新定位的仓储层写入。
#[test]
fn relocate_source_updates_local_path() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, _source_dir, source) = setup(&tmp);
    let new_path = tmp.path().join("elsewhere");
    std::fs::create_dir_all(&new_path).expect("建目录");

    let mut db = RepoDb::open(&repo_path).expect("开库");
    db.relocate_source(source.id.as_str(), new_path.to_str().unwrap())
        .expect("重新定位失败");
    let got = db
        .get_source(source.id.as_str())
        .expect("读")
        .expect("源在");
    assert_eq!(got.local_path, new_path.to_str().unwrap());
}

/// ⑧ 相册成员的来源源去重（相册点击时的可疑源判定用）。
#[test]
fn album_member_source_ids_are_deduplicated() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (repo_path, _source_dir, source) = setup(&tmp);
    let mut db = RepoDb::open(&repo_path).expect("开库");
    put_file(&mut db, &source, "a.png", &"a".repeat(64), 0);
    put_file(&mut db, &source, "b.png", &"b".repeat(64), 0);
    let album = db
        .create_album("repo-1", "相册", hp_core::AlbumKind::Fixed, None, None)
        .expect("建相册");
    for rel in ["a.png", "b.png"] {
        db.add_album_member(
            album.id.as_str(),
            &format!("file-{rel}"),
            hp_core::AddedBy::User,
            false,
        )
        .expect("加成员");
    }
    let ids = db
        .list_album_member_source_ids(album.id.as_str())
        .expect("读来源");
    assert_eq!(ids.len(), 1, "同一个源只应出现一次");
    assert_eq!(ids[0], source.id.as_str());
    let _ = Path::new("/");
}
