//! **按需扫描程序目录内部**（D263 / 用户口径：「扫描媒体」/「扫描文档」/「扫描全量」）。
//!
//! 用户明确要求：登记为程序之后，源面板右键要能显式选择
//! **「扫描媒体」/「扫描文档」/「扫描全量」**，即**主动**索引程序目录内部的素材。
//!
//! 本文件钉住五件事：
//!
//! 1. 「扫描媒体」只索引**图像 / 视频 / 音频**，文档不进索引；
//! 2. 「扫描文档」只索引**文本类 / PDF**，媒体不进索引；
//! 3. 「扫描全量」索引**全部**已知媒体类型；
//! 4. **被范围过滤掉的文件，其已有的行不得被删掉**（需求里点名的那个陷阱）；
//! 5. 按需扫描**不删任何行**（源里其它目录的行必须毫发无损——
//!    这一轮**没有遍历整个源**，缺失检测的前提不成立）。

use std::path::Path;

use hp_core::{MediaType, ProgramScanScope, Source};
use hp_media::ThumbnailCache;
use hp_repo::{NewProgram, RepoDb};
use hp_scanner::{ScanOptions, ScanProgress, Scanner};

/// 生成一张确定性的 PNG（内容无关，只要能被识别成 image）。
fn make_png(path: &Path) {
    let img = image::RgbImage::from_fn(32, 24, |x, y| image::Rgb([x as u8, y as u8, 7]));
    img.save(path).expect("保存 PNG 失败");
}

fn setup(tmp: &tempfile::TempDir) -> (RepoDb, Source) {
    let source_dir = tmp.path().join("games");
    std::fs::create_dir_all(&source_dir).expect("创建媒体源目录失败");
    let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "测试仓库").expect("创建仓库失败");
    let source = db
        .mount_source("test-repo", source_dir.to_str().unwrap(), None, None)
        .expect("挂载媒体源失败");
    (db, source)
}

fn scan(db: &mut RepoDb, source: &Source, cache: &ThumbnailCache) -> hp_scanner::ScanOutcome {
    let options = ScanOptions {
        full: false,
        thumbnail_cache: Some(cache.clone()),
        ..ScanOptions::default()
    };
    let mut progress = |_p: &ScanProgress| {};
    Scanner::new()
        .scan_source(db, source, &options, &mut progress)
        .expect("扫描失败")
}

/// 把一个目录登记为程序（模拟 `program.register` 的落点）。
fn register_program_row(db: &mut RepoDb, source: &Source, rel: &str) -> String {
    let now = hp_core::time::now_iso();
    let file_id = hp_core::FileId::generate();
    db.upsert_file(&hp_core::FileIndexRow {
        id: file_id.clone(),
        source_id: source.id.clone(),
        relative_path: rel.to_string(),
        media_type: MediaType::Program,
        marks: Vec::new(),
        content_hash: None,
        content_hash_algo: None,
        content_hash_algo_version: None,
        perceptual_hash: None,
        perceptual_hash_algo: None,
        perceptual_hash_algo_version: None,
        size: 0,
        mtime: now.clone(),
        width: None,
        height: None,
        scan_time: now,
        verify_status: hp_core::VerifyStatus::Ok,
        thumb_status: hp_core::ThumbStatus::NotGenerated,
        missing_status: 0,
        media_info_json: None,
    })
    .expect("写程序代表行失败");
    db.register_program(&NewProgram {
        file_id: file_id.as_str().to_string(),
        display_name: None,
        exe_relative_path: Some("Game.exe".into()),
        alt_launches_json: None,
        version: None,
        version_source: None,
    })
    .expect("写程序扩展行失败");
    file_id.as_str().to_string()
}

/// 建一个"典型游戏目录"：里面有图、有文档、有音频，还有一个 exe。
fn build_program_tree(root: &Path) {
    let game = root.join("多娜多娜");
    let inner = game.join("ver1.1");
    std::fs::create_dir_all(&inner).expect("创建游戏目录失败");
    std::fs::write(inner.join("Game.exe"), b"MZ fake exe").expect("写 exe 失败");
    // 媒体：图片 + 音频。
    make_png(&inner.join("cover.png"));
    make_png(&inner.join("shot1.png"));
    std::fs::write(inner.join("bgm.mp3"), b"ID3 fake audio").expect("写 mp3 失败");
    // 文档：文本 + PDF。
    std::fs::write(inner.join("readme.txt"), b"hello").expect("写 txt 失败");
    std::fs::write(inner.join("manual.pdf"), b"%PDF-1.7 fake").expect("写 pdf 失败");
}

/// 跑一次按需扫描。
fn scan_subtree(
    db: &mut RepoDb,
    source: &Source,
    dir_rel: &str,
    scope: ProgramScanScope,
    cache: &ThumbnailCache,
) -> hp_scanner::ScanOutcome {
    let options = ScanOptions {
        full: false,
        thumbnail_cache: Some(cache.clone()),
        ..ScanOptions::default()
    };
    let mut progress = |_p: &ScanProgress| {};
    Scanner::new()
        .scan_program_subtree(db, source, dir_rel, scope, &options, &mut progress)
        .expect("按需扫描失败")
}

fn indexed_paths(db: &RepoDb, source: &Source) -> Vec<String> {
    db.list_files_by_source(source.id.as_str())
        .expect("读索引")
        .iter()
        .map(|r| r.relative_path.clone())
        .collect()
}

/// 「扫描媒体」只索引图像 / 视频 / 音频，**文档不进索引**。
#[test]
fn media_scope_indexes_only_media_types() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    register_program_row(&mut db, &source, "多娜多娜");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan_subtree(
        &mut db,
        &source,
        "多娜多娜",
        ProgramScanScope::Media,
        &cache,
    );

    let paths = indexed_paths(&db, &source);
    assert!(
        paths.contains(&"多娜多娜/ver1.1/cover.png".to_string()),
        "图片必须被索引，实际：{paths:?}"
    );
    assert!(
        paths.contains(&"多娜多娜/ver1.1/shot1.png".to_string()),
        "图片必须被索引，实际：{paths:?}"
    );
    assert!(
        paths.contains(&"多娜多娜/ver1.1/bgm.mp3".to_string()),
        "音频必须被索引，实际：{paths:?}"
    );
    // 文档**不得**进索引。
    for banned in ["多娜多娜/ver1.1/readme.txt", "多娜多娜/ver1.1/manual.pdf"] {
        assert!(
            !paths.contains(&banned.to_string()),
            "{banned} 不在「扫描媒体」范围内，不得进索引，实际：{paths:?}"
        );
    }
}

/// 「扫描文档」只索引文本类 / PDF，**媒体不进索引**。
#[test]
fn document_scope_indexes_only_documents() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    register_program_row(&mut db, &source, "多娜多娜");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan_subtree(
        &mut db,
        &source,
        "多娜多娜",
        ProgramScanScope::Document,
        &cache,
    );

    let paths = indexed_paths(&db, &source);
    assert!(
        paths.contains(&"多娜多娜/ver1.1/readme.txt".to_string()),
        "文本必须被索引，实际：{paths:?}"
    );
    assert!(
        paths.contains(&"多娜多娜/ver1.1/manual.pdf".to_string()),
        "PDF 必须被索引，实际：{paths:?}"
    );
    for banned in [
        "多娜多娜/ver1.1/cover.png",
        "多娜多娜/ver1.1/shot1.png",
        "多娜多娜/ver1.1/bgm.mp3",
    ] {
        assert!(
            !paths.contains(&banned.to_string()),
            "{banned} 不在「扫描文档」范围内，不得进索引，实际：{paths:?}"
        );
    }
}

/// 「扫描全量」索引**全部**已知媒体类型。
#[test]
fn all_scope_indexes_every_recognised_media_type() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    register_program_row(&mut db, &source, "多娜多娜");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan_subtree(&mut db, &source, "多娜多娜", ProgramScanScope::All, &cache);

    let paths = indexed_paths(&db, &source);
    for expected in [
        "多娜多娜/ver1.1/cover.png",
        "多娜多娜/ver1.1/shot1.png",
        "多娜多娜/ver1.1/bgm.mp3",
        "多娜多娜/ver1.1/readme.txt",
        "多娜多娜/ver1.1/manual.pdf",
    ] {
        assert!(
            paths.contains(&expected.to_string()),
            "{expected} 必须被索引（扫描全量），实际：{paths:?}"
        );
    }
    // exe 不是媒体类型（`ext_to_media_type` 不认它），按 D11「未知类型不索引」跳过。
    assert!(
        !paths.contains(&"多娜多娜/ver1.1/Game.exe".to_string()),
        "exe 不是媒体类型，不进索引（与 D11 一致），实际：{paths:?}"
    );
}

/// **被范围过滤掉的文件，其已有的行不得被删掉**（需求里点名的那个陷阱）。
///
/// 场景：用户先「扫描全量」（图与文档都进了索引），再「扫描媒体」（只有图要）。
/// 第二次扫描若把文档的行删掉，用户就发现"文档凭空消失了"。
///
/// ⇒ **规则**：被范围过滤掉的文件**既不建新行，也不删旧行**。
#[test]
fn filtered_out_files_keep_their_existing_rows() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    register_program_row(&mut db, &source, "多娜多娜");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    // ① 先「扫描全量」：图与文档都进索引。
    scan_subtree(&mut db, &source, "多娜多娜", ProgramScanScope::All, &cache);
    let after_all = indexed_paths(&db, &source);
    assert!(
        after_all.contains(&"多娜多娜/ver1.1/readme.txt".to_string()),
        "前提：全量扫描后文档必须在索引里，实际：{after_all:?}"
    );

    // ② 再「扫描媒体」：文档不在范围内 ⇒ 不建新行，**但已有的行必须留着**。
    scan_subtree(
        &mut db,
        &source,
        "多娜多娜",
        ProgramScanScope::Media,
        &cache,
    );
    let after_media = indexed_paths(&db, &source);
    assert!(
        after_media.contains(&"多娜多娜/ver1.1/readme.txt".to_string()),
        "被范围过滤掉的文件**已有的行不得被删掉**，实际：{after_media:?}"
    );
    assert!(
        after_media.contains(&"多娜多娜/ver1.1/manual.pdf".to_string()),
        "被范围过滤掉的文件**已有的行不得被删掉**，实际：{after_media:?}"
    );
    assert!(
        after_media.contains(&"多娜多娜/ver1.1/cover.png".to_string()),
        "范围内的文件必须照常在索引里，实际：{after_media:?}"
    );
}

/// **整源扫描**同样不得删掉被范围过滤掉的文件已有的行。
///
/// 这条与上一条是**两条不同的路**（按需扫描 / 整源扫描），必须各自钉住：
/// 整源扫描有缺失检测，而缺失检测的判据是"索引里有、这次没遍历到"——
/// 被范围过滤掉的文件**确实没进 `prepared_list`**，因此必须显式把它们
/// 算作"这次遍历到过"。
#[test]
fn full_source_scan_keeps_rows_of_files_outside_the_program_scope() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    let program_file_id = register_program_row(&mut db, &source, "多娜多娜");
    // 用户给这个程序选了「扫描媒体」。
    db.set_program_scan_scope(&program_file_id, ProgramScanScope::Media)
        .expect("写内容范围失败");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    // ① 先「扫描全量」（按需扫描）：文档进了索引。
    scan_subtree(&mut db, &source, "多娜多娜", ProgramScanScope::All, &cache);
    let before = indexed_paths(&db, &source);
    assert!(
        before.contains(&"多娜多娜/ver1.1/readme.txt".to_string()),
        "前提：全量扫描后文档必须在索引里，实际：{before:?}"
    );

    // ② 整源扫描（范围 = 媒体）⇒ 文档不在范围内 ⇒ **不建新行，也不删旧行**。
    scan(&mut db, &source, &cache);
    let after = indexed_paths(&db, &source);
    assert!(
        after.contains(&"多娜多娜/ver1.1/readme.txt".to_string()),
        "整源扫描也不得删掉被范围过滤掉的文件已有的行，实际：{after:?}"
    );
    assert!(
        after.contains(&"多娜多娜/ver1.1/cover.png".to_string()),
        "范围内的文件必须照常在索引里，实际：{after:?}"
    );
}

/// **按需扫描不删源里其它目录的行**（缺失检测的前提不成立）。
///
/// 这一条是"按需扫描**完全不做缺失检测**"那条规则的**变异防护**：
/// 若有人把整源扫描的缺失检测照搬过来，源里其它目录（这次**根本没遍历到**）
/// 的行会被全部误判成"消失了"并删掉——那是数据损坏。
#[test]
fn scoped_scan_never_deletes_rows_outside_the_scanned_subtree() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);

    // 源里**另一个目录**（这次按需扫描完全不会遍历到它）。
    let elsewhere = root.join("普通照片");
    std::fs::create_dir_all(&elsewhere).expect("创建目录失败");
    make_png(&elsewhere.join("a.png"));
    make_png(&elsewhere.join("b.png"));

    // 先整源扫一遍：两处都进索引。
    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source, &cache);
    let before = indexed_paths(&db, &source);
    assert!(
        before.contains(&"普通照片/a.png".to_string()),
        "前提：整源扫描后普通目录必须在索引里，实际：{before:?}"
    );

    // 按需扫描只扫"多娜多娜"⇒ "普通照片"这次**根本没被遍历到**。
    register_program_row(&mut db, &source, "多娜多娜");
    scan_subtree(&mut db, &source, "多娜多娜", ProgramScanScope::All, &cache);

    let after = indexed_paths(&db, &source);
    assert!(
        after.contains(&"普通照片/a.png".to_string()),
        "按需扫描**不得**删掉没遍历到的目录的行（缺失检测的前提不成立），实际：{after:?}"
    );
    assert!(
        after.contains(&"普通照片/b.png".to_string()),
        "按需扫描**不得**删掉没遍历到的目录的行（缺失检测的前提不成立），实际：{after:?}"
    );
}

/// **默认范围是 `none`**：新登记的程序**默认不索引内部**。
///
/// 这正是本轮性能收益的来源——用户要素材得**自己点一次**。
#[test]
fn a_newly_registered_program_defaults_to_not_indexing_its_interior() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    let program_file_id = register_program_row(&mut db, &source, "多娜多娜");

    let row = db
        .get_program(&program_file_id)
        .expect("查程序")
        .expect("程序扩展行必须在");
    assert_eq!(
        row.scan_scope,
        ProgramScanScope::None,
        "新登记的程序默认**不索引内部**（性能收益的来源）"
    );

    // 整源扫描也不该索引它的内部。
    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source, &cache);
    let paths = indexed_paths(&db, &source);
    for banned in ["多娜多娜/ver1.1/cover.png", "多娜多娜/ver1.1/readme.txt"] {
        assert!(
            !paths.contains(&banned.to_string()),
            "{banned} 不得进索引（默认范围 = none），实际：{paths:?}"
        );
    }
}

/// **范围 `none` 的按需扫描什么都不做**（而不是报错）。
///
/// 调用方应当直接改那一列（`set_program_scan_scope`），不必起一次扫描；
/// 但万一路径走到这里，也不该把它当成"失败"。
#[test]
fn none_scope_scoped_scan_is_a_no_op() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    register_program_row(&mut db, &source, "多娜多娜");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    let outcome = scan_subtree(&mut db, &source, "多娜多娜", ProgramScanScope::None, &cache);
    assert_eq!(outcome.indexed, 0, "范围 none 不得索引任何东西");
    let paths = indexed_paths(&db, &source);
    assert!(
        !paths.contains(&"多娜多娜/ver1.1/cover.png".to_string()),
        "范围 none 不得索引内部，实际：{paths:?}"
    );
}

/// **按需扫描扫的是用户点名的那棵子树**，不是整个源。
#[test]
fn scoped_scan_only_touches_the_named_subtree() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    // 源里另一个**普通**目录（不是程序候选：没有 exe / 指纹）。
    let elsewhere = root.join("照片");
    std::fs::create_dir_all(&elsewhere).expect("创建目录失败");
    make_png(&elsewhere.join("a.png"));

    register_program_row(&mut db, &source, "多娜多娜");
    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan_subtree(&mut db, &source, "多娜多娜", ProgramScanScope::All, &cache);

    let paths = indexed_paths(&db, &source);
    assert!(
        paths.contains(&"多娜多娜/ver1.1/cover.png".to_string()),
        "点名的那棵子树必须被索引，实际：{paths:?}"
    );
    assert!(
        !paths.contains(&"照片/a.png".to_string()),
        "子树之外的文件**不得**被这次按需扫描索引（它只扫用户点名的地方），实际：{paths:?}"
    );
}

/// **兄弟目录不得继承上一个兄弟的内容范围**（D263 的范围继承）。
///
/// `WalkDir` 是 DFS：访问完 `A/` 之后会回到**兄弟** `B/`。若范围靠"栈里最后一个
/// 深度 ≤ 当前深度"的条目来继承，DFS 走到兄弟时会把**上一个兄弟的深层条目**
/// 当成自己的祖先——于是 `B/` 继承了 `A/` 的范围。
///
/// 后果：用户在 `A/` 选了「扫描文档」，`B/` 里的**图片**就被错误地按"只收文档"
/// 过滤掉了——`B/` 明明是普通目录，它的图片**必须**照常索引。
///
/// 这条是范围继承逻辑的**变异防护**：继承改成"按路径取"或"不清栈"时立刻红。
#[test]
fn a_sibling_directory_does_not_inherit_the_previous_siblings_scope() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();

    // `A/` 是已登记的程序，用户给它选了「扫描文档」（只收文本类 / PDF）。
    let a = root.join("A");
    std::fs::create_dir_all(a.join("sub")).expect("创建 A 目录失败");
    std::fs::write(a.join("readme.txt"), b"hello").expect("写 txt 失败");
    make_png(&a.join("sub").join("deep.png"));
    let program_file_id = register_program_row(&mut db, &source, "A");
    db.set_program_scan_scope(&program_file_id, ProgramScanScope::Document)
        .expect("写内容范围失败");

    // `B/` 是**同级**的普通目录（不是程序）。
    let b = root.join("B");
    std::fs::create_dir_all(&b).expect("创建 B 目录失败");
    make_png(&b.join("photo.jpg"));

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source, &cache);

    let paths = indexed_paths(&db, &source);
    assert!(
        paths.contains(&"B/photo.jpg".to_string()),
        "兄弟目录 `B/` 不得继承 `A/` 的内容范围（它是普通目录，图片必须照常索引），实际：{paths:?}"
    );
    // 对照：`A/` 的内部**按**「扫描文档」过滤（图片不收、文本收）。
    assert!(
        paths.contains(&"A/readme.txt".to_string()),
        "`A/` 内部的文本必须被索引（范围 = 文档），实际：{paths:?}"
    );
    assert!(
        !paths.contains(&"A/sub/deep.png".to_string()),
        "`A/` 内部的图片不在「扫描文档」范围内，不得进索引，实际：{paths:?}"
    );
}

/// **范围列写进库里、读得回来**（迁移 0018 的落点）。
#[test]
fn the_scan_scope_column_round_trips() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_program_tree(&root);
    let program_file_id = register_program_row(&mut db, &source, "多娜多娜");

    for scope in [
        ProgramScanScope::None,
        ProgramScanScope::Media,
        ProgramScanScope::Document,
        ProgramScanScope::All,
    ] {
        db.set_program_scan_scope(&program_file_id, scope)
            .expect("写内容范围失败");
        let row = db
            .get_program(&program_file_id)
            .expect("查程序")
            .expect("程序扩展行必须在");
        assert_eq!(row.scan_scope, scope, "范围必须原样读回");
    }
}
