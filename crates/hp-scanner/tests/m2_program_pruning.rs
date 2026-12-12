//! 程序目录**不递归索引**（D262 / 规划 §10.3）与**三档扫描策略**（D263）回归。
//!
//! 口径（用户裁决 + 规划 §7.2）：一个绿色版程序的目录**内部**不许进索引——
//! Unity 游戏的 `*_Data\` 里有几万张 `.png` / `.dds` / `.ogg`，全索引进来的后果是
//! `F:\YX` 一个源被撑到几万行垃圾。
//!
//! **D263 起扫描分三档**（见 `hp_core::ScanStrategy`）：
//!
//! | 档 | 适用对象 | 行为 |
//! | --- | --- | --- |
//! | `full` | 普通目录 | 递归 + 哈希 + 解码 + 缩略图 |
//! | `program_shallow` | **已登记**的程序根（范围 `none`） | 只登记根、**不递归** |
//! | `program_candidate` | **像程序但未登记**的目录 | **不递归**、内部一行都不建 |
//!
//! 本文件钉住六件事：
//! 1. 已登记程序根**内部**的文件一行都不建；
//! 2. 已登记程序根**自身**那一行由 `program.register` 拥有，扫描不删不改；
//! 3. **取消登记即恢复递归**（判据每轮现取，不需要额外的收敛任务）；
//! 4. **未登记但像程序的目录也不索引内部**（第三档，D263 的性能收益来源）；
//! 5. **普通目录照常索引**（第三档不得误伤）；
//! 6. **登记之前那个目录已经被索引过**：登记后下一轮扫描必须把子树内部的行**清掉**。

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

/// **取消登记 ⇒ 档位从 `program_shallow` 变成 `program_candidate`**（D263）。
///
/// 判据每轮扫描**现取**，因此取消登记之后下一轮扫描立刻换档——
/// 没有"登记时删过一次、取消后要等某个后台任务补回来"这种中间态。
///
/// ### D263 之后的精确口径
///
/// 取消登记后那个目录**仍然是"像程序"**，因此它落到 `program_candidate` 档：
/// 依然**不递归、内部一行都不建**。
///
/// **这不是"取消登记没生效"**：内部行在登记状态下就**一行都没有**（见上面那个用例），
/// 取消登记后要恢复索引，用户得**自己把它变成一个普通目录**（挪走 exe）
/// 或者**登记它并选一个内容范围**（见 `m3_program_scoped_scan.rs`）。
///
/// 那"取消登记即恢复递归"这句话去哪了？它变成了：**取消登记 ⇒ 从"完全不索引"
/// 变成"先不索引、等你决定"**——不再由扫描器替用户裁定了。
///
/// 这条用例断言两件事：
/// ① 登记状态下内部**没有**行；
/// ② 取消登记后内部**仍然没有**行（档位换成了候选，不是"全量"）。
#[test]
fn unregistering_downgrades_the_tier_instead_of_keeping_it_shallow() {
    // 判据每轮扫描**现取**，因此取消登记之后下一轮扫描立刻换档——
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
    let paths: Vec<&str> = after.iter().map(|r| r.relative_path.as_str()).collect();
    assert!(
        !paths
            .iter()
            .any(|p| p.starts_with("多娜多娜/") && p.contains("asset0.png")),
        "取消登记后档位变成 `program_candidate`（仍未登记、仍像程序）⇒ 内部依旧不索引，实际索引：{paths:?}"
    );
    // 代表行确实没了（取消登记生效了）。
    assert!(
        !paths.contains(&"多娜多娜"),
        "取消登记后代表行必须消失（否则说明删除没生效），实际索引：{paths:?}"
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

/// **第三档：未登记但"像程序"的目录也不索引内部**（D263）。
///
/// 现场是按用户口径组织的：`多娜多娜`（用户视角的程序）下有一层 `多娜多娜ver1.1`
/// （真的含 exe）。
///
/// **D263 之前**这条断言是"两层都必须完整进索引"（剪枝判据不得是"扫到 exe"）。
/// **D263 起**口径变了：未登记但**像程序**的目录走 `program_candidate` 档——
/// **不递归、内部一行都不建**。
///
/// ### 这条变更**没有**违反规划 §10.3 的"判据只能是已登记"
///
/// 那条约束针对的是"**替用户做决定**"：按"扫到 exe 就剪枝"会把
/// `多娜多娜ver1.1` 判成程序根，于是把用户登记的那层 `多娜多娜` 与它的父目录
/// 一起剪掉——那是"用户没登记的东西被程序自己决定了"。
///
/// 第三档**不替用户做决定**：
///
/// - 判据是**引擎指纹 / 非黑名单 exe**（与候选面板 `program.candidates` 同一套纯判据），
///   **不是**"目录里有任何 exe 就剪"；
/// - 候选目录**一行都不建**（连代表行也不建）——身份仍归 `program.register`；
/// - 候选**依然对用户可见**（候选面板读的是文件系统，不是索引），
///   用户登记它之后档位变成 `program_shallow`。
///
/// ⇒ 未登记的游戏目录**从头就没有内部行**，用户后来登记它时**不需要重扫**——
/// 这正是本轮省下的那笔"先写几千行再删几千行"。
#[test]
fn unregistered_program_like_directory_is_not_indexed_internally() {
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_game_tree(&root);

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source, &cache);
    let rows = db.list_files_by_source(source.id.as_str()).unwrap();
    let paths: Vec<&str> = rows.iter().map(|r| r.relative_path.as_str()).collect();

    // ① **像程序的那一支**（含 exe 的那层与它上面的那一层）内部一行都没有。
    for banned in [
        "多娜多娜/多娜多娜ver1.1/Game.exe",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset0.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset1.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset2.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/bgm.ogg",
    ] {
        assert!(
            !paths.contains(&banned),
            "{banned} 不得进索引（未登记的程序候选整支跳过），实际索引：{paths:?}"
        );
    }
    // ② 命中的程序目录被**全自动登记**为 `MediaType::Program` 代表行（含推荐主 exe），
    //    而其上层普通容器目录与内部文件不额外建程序行。
    let prog_row = rows
        .iter()
        .find(|r| r.relative_path == "多娜多娜/多娜多娜ver1.1")
        .expect("全自动识别应为命中的程序目录建代表行");
    assert_eq!(prog_row.media_type, MediaType::Program);
    let ext = db
        .get_program(prog_row.id.as_str())
        .expect("查程序扩展行失败")
        .expect("应自动创建 programs 扩展行");
    assert_eq!(ext.exe_relative_path.as_deref(), Some("Game.exe"));

    // ③ **普通目录照常索引**（第三档不得误伤）：同级存档包与根上的图片。
    assert!(
        paths.contains(&"官方中文版适用全CG存档/cover.png"),
        "普通目录必须照常索引，实际索引：{paths:?}"
    );
    assert!(paths.contains(&"top.png"), "根上的普通文件必须照常索引");
}

/// 加入 `program_ignores` 的目录在全自动扫描时不再被登记为程序，内部资源照常索引。
#[test]
fn ignored_program_directory_is_not_auto_registered_and_scans_normally() {
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_game_tree(&root);
    db.ignore_program_dir(source.id.as_str(), "多娜多娜/多娜多娜ver1.1")
        .expect("加入忽略清单失败");

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source, &cache);
    let rows = db.list_files_by_source(source.id.as_str()).unwrap();
    assert!(
        !rows.iter().any(|r| r.media_type == MediaType::Program),
        "被忽略的目录不得再自动登记为程序"
    );
    assert!(
        rows.iter()
            .any(|r| r.relative_path == "多娜多娜/多娜多娜ver1.1/Game_Data/asset0.png"),
        "被忽略的目录应按普通目录照常索引内部媒体"
    );
}

/// **第三档不得误伤普通目录**：一堆 jpg 的目录必须**完整**索引。
///
/// 这条是第三档的**变异防护**：判据若写成"目录里有 exe 就跳"或"目录里有任何
/// 二进制文件就跳"，这个用例会立刻红（jpg 不是 exe，但一个粗判据很容易把它扫进去）。
#[test]
fn ordinary_media_directories_are_fully_indexed() {
    let tmp = tempfile::tempdir().expect("创建临时目录失败");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    // 一个纯图片目录（没有任何 exe / 引擎指纹）。
    let photos = root.join("照片");
    std::fs::create_dir_all(&photos).expect("创建照片目录失败");
    for i in 0..3 {
        make_png(&photos.join(format!("p{i}.png")));
    }
    // 一个带**黑名单** exe 的目录：黑名单里的 exe **不算**程序特征
    //（`UnityCrashHandler64.exe` 几乎每个 Unity 游戏都有，它不代表"启动这个程序"）。
    let tool_dir = root.join("工具");
    std::fs::create_dir_all(&tool_dir).expect("创建工具目录失败");
    std::fs::write(tool_dir.join("UnityCrashHandler64.exe"), b"MZ fake exe").expect("写 exe 失败");
    make_png(&tool_dir.join("shot.png"));

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    scan(&mut db, &source, &cache);
    let rows = db.list_files_by_source(source.id.as_str()).unwrap();
    let paths: Vec<&str> = rows.iter().map(|r| r.relative_path.as_str()).collect();

    for expected in ["照片/p0.png", "照片/p1.png", "照片/p2.png", "工具/shot.png"] {
        assert!(
            paths.contains(&expected),
            "{expected} 必须被索引（普通目录 / 只有黑名单 exe 的目录都不是程序候选），实际索引：{paths:?}"
        );
    }
}

/// **登记之前那个目录已经被索引过**：登记后下一轮扫描必须把子树内部的行**清掉**。
///
/// 这是真机实测抓到的缺陷（D262）：剪枝只管"不再新建"，而**已经存在**的行因为
/// `root.join(path).exists()` 恒为真（文件确实还在磁盘上）永远进不了清理分支——
/// 表现为"登记了程序，媒体预览里却还是那几千张素材图"。
///
/// 判据必须是**用户的登记决定**（不是磁盘事实），因此这里直接真删、不走两步法：
/// 两步法是为"文件可能只是搬走了"设计的，而程序子树的判据与磁盘无关。
///
/// ### D263 之后这条用例的构造改了
///
/// 未登记时那个目录是 `program_candidate` 档，**内部一行都不建**——
/// 于是"先扫一遍把素材索引进去"这个前提**不再成立**。
///
/// 但**清理路径本身必须继续被覆盖**：历史库（升级前扫过的）里那些行**还在**，
/// 用户登记程序之后必须被清掉。因此这里**手工**把那些行塞进库里
/// （模拟"升级前扫过的库"），再验证登记后下一轮扫描把它们清掉。
///
/// 这比"扫出来再清掉"更强：它直接模拟**真实用户升级后**的状态。
#[test]
fn registering_after_indexing_purges_the_already_indexed_subtree() {
    let tmp = tempfile::tempdir().expect("临时目录");
    let (mut db, source) = setup(&tmp);
    let root = Path::new(&source.local_path).to_path_buf();
    build_game_tree(&root);

    let cache = ThumbnailCache::new(tmp.path().join("thumbs"));
    // ① 模拟"升级前扫过的库"：手工把子树内部的行塞进库里
    //    （D263 之后未登记的程序候选压根不会被扫进去，所以只能手工构造）。
    let legacy_rows = [
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset0.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/asset1.png",
        "多娜多娜/多娜多娜ver1.1/Game_Data/bgm.ogg",
    ];
    for rel in legacy_rows {
        let id = hp_core::FileId::generate();
        let now = hp_core::time::now_iso();
        db.upsert_file(&hp_core::FileIndexRow {
            id,
            source_id: source.id.clone(),
            relative_path: rel.to_string(),
            media_type: MediaType::Image,
            marks: Vec::new(),
            content_hash: None,
            content_hash_algo: None,
            content_hash_algo_version: None,
            perceptual_hash: None,
            perceptual_hash_algo: None,
            perceptual_hash_algo_version: None,
            size: 10,
            mtime: now.clone(),
            width: None,
            height: None,
            scan_time: now,
            verify_status: hp_core::VerifyStatus::Ok,
            thumb_status: hp_core::ThumbStatus::NotGenerated,
            missing_status: 0,
            media_info_json: None,
        })
        .expect("塞历史行失败");
    }
    let before = db.list_files_by_source(source.id.as_str()).unwrap();
    let before_paths: Vec<&str> = before.iter().map(|r| r.relative_path.as_str()).collect();
    assert!(
        before_paths
            .iter()
            .any(|p| p.ends_with("Game_Data/asset0.png")),
        "前提：历史行必须已在库里（否则本用例测不到清理），实际：{before_paths:?}"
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
