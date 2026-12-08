//! 程序目录**不递归索引**（D262 / 规划 §10.3）回归。
//!
//! 口径（用户裁决 + 规划 §7.2）：一个绿色版程序的目录**内部**不许进索引——
//! Unity 游戏的 `*_Data\` 里有几万张 `.png` / `.dds` / `.ogg`，全索引进来的后果是
//! `F:\YX` 一个源被撑到几万行垃圾。
//!
//! 剪枝的**判据只能是"已登记的程序根"**，不能是"扫到 exe 就剪枝"：实测样本里
//! `SLG\多娜多娜\多娜多娜ver1.1\` 才是含 exe 的那层，而用户登记的是 `多娜多娜`；
//! 按 exe 剪枝会把父目录与同级的存档包一起剪掉——"用户没登记的东西被程序自己决定了"。
//!
//! 本文件钉住三件事：
//! 1. 已登记程序根**内部**的文件一行都不建；
//! 2. 已登记程序根**自身**那一行由 `program.register` 拥有，扫描不删不改；
//! 3. **取消登记即恢复递归**（判据每轮现取，不需要额外的收敛任务）。

use std::path::Path;

use hp_core::{HpError, MediaType, Source};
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

/// 把一个目录登记为程序：先手工建 `files` 代表行（模拟 `program.register` 的落点），
/// 再写扩展行。**这里不调桥接层的命令**——本 crate 的职责是"剪枝判据读得到程序根"。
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

/// 建一个"典型绿色版游戏"目录树：根 + `Game.exe` + `Game_Data\` 里一堆素材 + 同级非程序目录。
fn build_game_tree(root: &Path) {
    let game = root.join("多娜多娜");
    let inner = game.join("多娜多娜ver1.1");
    let data_dir = inner.join("Game_Data");
    std::fs::create_dir_all(&data_dir).expect("创建游戏目录失败");
    std::fs::write(inner.join("Game.exe"), b"MZ fake exe").expect("写 exe 失败");
    // 这是"会被灌进索引"的那批垃圾：三张 png + 一个 ogg。
    for i in 0..3 {
        make_png(&data_dir.join(format!("asset{i}.png")));
    }
    std::fs::write(data_dir.join("bgm.ogg"), b"OggS fake").expect("写 ogg 失败");
    // 同级还有一个**非程序**目录（用户的存档包之类），它必须照常索引。
    let sibling = root.join("官方中文版适用全CG存档");
    std::fs::create_dir_all(&sibling).expect("创建同级目录失败");
    make_png(&sibling.join("cover.png"));
    // 根上还有一个普通图片，也必须照常索引。
    make_png(&root.join("top.png"));
}

#[test]
fn registered_program_subtree_is_not_indexed_at_all() {
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_game_tree(&root);
    // 登记的是**用户视角的**程序根（`多娜多娜`），不是含 exe 的那层
    // （`多娜多娜ver1.1`）——这正是规划 §3.2 ① 的实测形态。
    let program_file_id = register_program_row(&mut db, &source, "多娜多娜");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    let outcome = scan(&mut db, &source, &cache);

    let rows = db.list_files_by_source(source.id.as_str()).expect("读索引");
    let paths: Vec<&str> = rows.iter().map(|r| r.relative_path.as_str()).collect();

    // ① 程序目录内部**一行都没有**（含 exe 本身、三张 png、ogg）。
    for banned in [
        "多娜多娜/多娜多娜ver1.1/Game.exe",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset0.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset1.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset2.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/bgm.ogg",
    ] {
        assert!(
            !paths.contains(&banned),
            "{banned} 不得进索引（程序目录不递归索引），实际索引：{paths:?}"
        );
    }

    // ② 程序根自身那一行**仍在**（它由 `program.register` 拥有，扫描不碰）。
    let program_row = rows
        .iter()
        .find(|r| r.relative_path == "多娜多娜")
        .expect("程序根的代表行不得被扫描删掉");
    assert_eq!(program_row.id.as_str(), program_file_id);
    assert_eq!(program_row.media_type, MediaType::Program);
    assert_eq!(
        program_row.missing_status, 0,
        "程序根在磁盘上还在，不得判缺失"
    );

    // ③ 同级目录与根上的普通文件**照常索引**（剪枝只砍被登记的那一支）。
    assert!(
        paths.contains(&"官方中文版适用全CG存档/cover.png"),
        "同级目录必须照常索引"
    );
    assert!(paths.contains(&"top.png"), "根上的普通文件必须照常索引");

    // ④ 程序行不带任何派生数据（目录哈希不可接受，规划 §3.2 ⑦）。
    assert_eq!(program_row.content_hash, None, "程序行不得有内容哈希");
    assert_eq!(program_row.thumb_status, hp_core::ThumbStatus::NotGenerated);
    let _ = outcome; // 计数不是本用例的判据（它会随素材变化）
}

#[test]
fn unregistering_restores_recursion_without_extra_convergence() {
    // 判据每轮扫描**现取**，因此取消登记之后下一轮扫描立刻恢复递归——
    // 没有"登记时删过一次、取消后要等某个后台任务补回来"这种中间态。
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_game_tree(&root);
    let program_file_id = register_program_row(&mut db, &source, "多娜多娜");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source, &cache);
    let before = db.list_files_by_source(source.id.as_str()).unwrap();
    assert!(
        !before
            .iter()
            .any(|r| r.relative_path.contains("asset0.png")),
        "登记状态下内部素材不进索引"
    );

    // 取消登记 = 删掉代表行（`delete_files` 会沿 DERIVED_TABLES 带走 programs / program_runs）。
    db.delete_files(&[program_file_id]).expect("取消登记");
    scan(&mut db, &source, &cache);
    let after = db.list_files_by_source(source.id.as_str()).unwrap();
    assert!(
        after
            .iter()
            .any(|r| r.relative_path == "多娜多娜/多娜多娜ver1.1/Game_Data/asset0.png"),
        "取消登记后必须恢复递归，实际索引：{:?}",
        after
            .iter()
            .map(|r| r.relative_path.as_str())
            .collect::<Vec<_>>()
    );
}

#[test]
fn program_roots_are_per_source() {
    // 程序根集合按**源**取（`program_root_prefixes(source_id)`）：
    // 另一个源里同名的相对路径不该被这个源的剪枝判据命中。
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let (mut db, source_a) = setup(&tmp);
    let root_a = Path::new(&source_a.local_path).to_path_buf();
    build_game_tree(&root_a);
    register_program_row(&mut db, &source_a, "多娜多娜");

    // 第二个源：只有一个同名目录，里面一张图。
    let dir_b = tmp.path().join("photos");
    let inner = dir_b.join("多娜多娜");
    std::fs::create_dir_all(&inner).expect("创建源 B 目录失败");
    make_png(&inner.join("pic.png"));
    let source_b = db
        .mount_source("test-repo", dir_b.to_str().unwrap(), None, None)
        .expect("挂载源 B 失败");

    let prefixes_b = db
        .program_root_prefixes(source_b.id.as_str())
        .expect("取程序根");
    assert!(prefixes_b.is_empty(), "源 B 没有登记任何程序，判据必须为空");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source_b, &cache);
    let rows_b = db.list_files_by_source(source_b.id.as_str()).unwrap();
    assert!(
        rows_b.iter().any(|r| r.relative_path == "多娜多娜/pic.png"),
        "源 A 的登记不得影响源 B 的索引"
    );
}

/// 变异防护：如果剪枝判据被改成"扫到 exe 就剪枝"，这个用例会红。
///
/// 现场是按用户口径组织的：`多娜多娜`（用户视角的程序）下有一层 `多娜多娜ver1.1`
/// （真的含 exe）。**不登记任何程序**时，两层都必须完整进索引——包括同级目录。
/// 这条断言把"启发式剪枝"这条错误路线钉死：它一旦被引入，这里的行数立刻少掉一大半。
#[test]
fn scanning_without_registration_indexes_everything_including_exe_dirs() {
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_game_tree(&root);

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source, &cache);
    let rows = db.list_files_by_source(source.id.as_str()).unwrap();
    let paths: Vec<&str> = rows.iter().map(|r| r.relative_path.as_str()).collect();
    for expected in [
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset0.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset1.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset2.png",
        "官方中文版适用全CG存档/cover.png",
        "top.png",
    ] {
        assert!(
            paths.contains(&expected),
            "未登记任何程序时 {expected} 必须被索引（剪枝判据不得是「扫到 exe」），实际：{paths:?}"
        );
    }
    // `Game.exe` 本身不是已知媒体类型（扩展名 `exe` 不在表里），按 D11「未知类型不索引」跳过。
    assert!(
        !paths.contains(&"多娜多娜/多娜多娜ver1.1/Game.exe"),
        "exe 不是媒体类型，未登记时也不进索引（与 D11 一致）"
    );
}

/// **登记之前那个目录已经被索引过**：登记后下一轮扫描必须把子树内部的行**清掉**。
///
/// 这是真机实测抓到的缺陷（D262）：剪枝只管"不再新建"，而**已经存在**的行因为
/// `root.join(path).exists()` 恒为真（文件确实还在磁盘上）永远进不了清理分支——
/// 表现为"登记了程序，媒体预览里却还是那几千张素材图"。
///
/// 判据必须是**用户的登记决定**（不是磁盘事实），因此这里直接真删、不走两步法：
/// 两步法是为"文件可能只是搬走了"设计的，而程序子树的判据与磁盘无关。
#[test]
fn registering_after_indexing_purges_the_already_indexed_subtree() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_game_tree(&root);

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    // ① 先扫一遍（此时**没有**登记任何程序）→ 子树内部的行都进了索引。
    scan(&mut db, &source, &cache);
    let before = db.list_files_by_source(source.id.as_str()).unwrap();
    let before_paths: Vec<&str> = before.iter().map(|r| r.relative_path.as_str()).collect();
    assert!(
        before_paths
            .iter()
            .any(|p| p.ends_with("Game_Data/asset0.png")),
        "前提：未登记时素材图必须已被索引（否则本用例测不到清理），实际：{before_paths:?}"
    );

    // ② 再登记程序根。
    register_program_row(&mut db, &source, "多娜多娜");

    // ③ 再扫一遍 → 子树内部的行必须**被清掉**（不是只"不再新增"）。
    scan(&mut db, &source, &cache);
    let after = db.list_files_by_source(source.id.as_str()).unwrap();
    let after_paths: Vec<&str> = after.iter().map(|r| r.relative_path.as_str()).collect();
    let inside: Vec<&&str> = after_paths
        .iter()
        .filter(|p| p.starts_with("多娜多娜/"))
        .collect();
    assert!(
        inside.is_empty(),
        "登记后子树内部的行必须被清掉，仍残留 {} 行：{:?}",
        inside.len(),
        &inside[..inside.len().min(6)]
    );
    // 代表行仍在（它 `media_type = 'program'`，由 register 拥有）。
    assert!(
        after.iter().any(|r| r.relative_path == "多娜多娜"),
        "程序根的代表行不得被清理掉"
    );
    // 同级目录与根上的普通文件不受影响。
    assert!(after_paths.contains(&"top.png"));
    assert!(after_paths.contains(&"官方中文版适用全CG存档/cover.png"));
}

/// 编译期护栏：`reject_program_rows` 的判据必须来自 `MediaType::is_program`
/// （不是各命令内联 `== Program`）——本用例只在这里引用一次，确保谓词可见。
#[test]
fn is_program_predicate_is_the_single_judgement() {
    assert!(MediaType::Program.is_program());
    assert!(!MediaType::Pdf.is_program());
    assert!(!MediaType::Image.is_program());
    // 程序**不是**书：相册属性「文档」不收它（D262 裁决 5）。
    assert!(!MediaType::Program.is_book());
    // 六条磁盘类命令拒绝程序行时用的是 `validation` 码（契约 §3.21）。
    let err = HpError::InvalidArgument("这是程序目录".into());
    assert_eq!(err.code(), "validation");
}
