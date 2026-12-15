use super::*;

/// 造一个目录的枚举结果：`files` = (名字, 字节数)，`subdirs` = 子目录名。
fn listing(files: &[(&str, u64)], subdirs: &[&str]) -> DirListing {
    DirListing {
        files: files
            .iter()
            .map(|(name, size)| FileEntry {
                name: (*name).to_string(),
                size: *size,
            })
            .collect(),
        subdirs: subdirs.iter().map(|s| (*s).to_string()).collect(),
    }
}

/// 造一个 exe（字节数固定，便于断言排序）。
fn exe(name: &str) -> (&str, u64) {
    (name, 4096)
}

// ───────────── 噪声目录（依赖 / 版本库 / 构建缓存） ─────────────

/// **噪声目录名否决**：大小写不敏感，只看目录名不看文件名。
#[test]
fn vendored_directory_names_are_vetoed_case_insensitively() {
    assert!(is_vendored_dir_name("node_modules"));
    assert!(is_vendored_dir_name("Node_Modules"));
    assert!(is_vendored_dir_name(".git"));
    assert!(is_vendored_dir_name("venv"));
    // 普通目录名（哪怕像依赖）不否决。
    assert!(!is_vendored_dir_name("Games"));
    assert!(!is_vendored_dir_name("node_modules_backup"));
    assert!(!is_vendored_dir_name(""));
}

/// **相对路径任意一段命中就否决**：`Ikenai_Life/Tool/node_modules/acorn` 命中。
#[test]
fn relative_paths_hitting_a_vendored_segment_are_vetoed() {
    assert!(path_hits_vendored_dir("node_modules"));
    assert!(path_hits_vendored_dir(
        "Ikenai_Life/Tool/node_modules/acorn"
    ));
    assert!(path_hits_vendored_dir("Tool/node_modules/x"));
    // 名字里带 `node_modules` 但不是独立一段 → 不否决（是用户真实的目录名）。
    assert!(!path_hits_vendored_dir("node_modules_backup/x"));
    assert!(!path_hits_vendored_dir("Games/Alice"));
    // 源根（空串）不是噪声目录。
    assert!(!path_hits_vendored_dir(""));
}

// ───────────── 黑名单与排序 ─────────────

#[test]
fn blacklist_filters_noise_exes_case_insensitively() {
    // 规划 §3.2 ② 的实测语料。
    assert!(is_blacklisted_exe("UnityCrashHandler64.exe"));
    assert!(is_blacklisted_exe("unitycrashhandler64.exe"));
    assert!(!is_blacklisted_exe("通知_helper.exe"));
    assert!(is_blacklisted_exe("Config.exe"));
    assert!(is_blacklisted_exe("补丁安装程序.exe"));
    // 不在黑名单里的不算被排除。
    assert!(!is_blacklisted_exe("Game.exe"));
    assert!(!is_blacklisted_exe("Game_CN.exe"));
}

#[test]
fn exe_candidates_are_blacklist_filtered_and_stably_ordered() {
    let mut index = DirIndex::new();
    index.insert(
        "",
        listing(
            &[
                exe("UnityCrashHandler64.exe"),
                exe("notification_helper.exe"),
                exe("Game.exe"),
                exe("zzz_helper.exe"),
                exe("setup.exe"),
            ],
            &[],
        ),
    );
    let got = index.exe_candidates("");
    let names: Vec<&str> = got.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(
        names,
        vec!["Game.exe", "zzz_helper.exe"],
        "黑名单外的干扰项必须排除，且像启动器的 Game 在前"
    );
}

#[test]
fn exe_order_is_launcher_first_then_bigger_then_lexicographic() {
    let mut index = DirIndex::new();
    index.insert(
        "",
        listing(
            &[
                ("plain.exe", 100),
                ("Game.exe", 10),
                ("launcher.exe", 10),
                ("aaa.exe", 9999),
            ],
            &[],
        ),
    );
    let candidates = index.exe_candidates("");
    let names: Vec<&str> = candidates.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(
        names,
        vec!["Game.exe", "launcher.exe", "aaa.exe", "plain.exe"],
        "先按像启动器、再按体积降序、最后按字典序"
    );
}

#[test]
fn engine_evidence_reads_collected_names_only() {
    let mut index = DirIndex::new();
    index.insert(
        "",
        listing(
            &[("UnityPlayer.dll", 1), ("data.xp3", 1)],
            &["MonoBleedingEdge"],
        ),
    );
    let evidence = index.engine_evidence("");
    assert!(evidence.iter().any(|e| e == "UnityPlayer.dll"));
    assert!(evidence.iter().any(|e| e == "MonoBleedingEdge/"));
    assert!(evidence.iter().any(|e| e.contains("Kirikiri")));
    // 证据顺序是契约（面板直接 join 显示）：Unity 在前、xp3 在后。
    assert_eq!(
        evidence.first().map(String::as_str),
        Some("UnityPlayer.dll")
    );
    assert_eq!(
        evidence.last().map(String::as_str).unwrap_or(""),
        "data.xp3（Kirikiri）"
    );
}

#[test]
fn directories_without_exe_or_fingerprint_are_not_candidates() {
    // 规划 §3.2 ⑥：`新建文件夹\ATC\` 是空目录，不该冒出来当候选。
    let mut index = DirIndex::new();
    index.insert("", listing(&[], &[]));
    index.insert("新建文件夹/ATC", listing(&[], &[]));
    assert!(!index.is_program_candidate(""));
    assert!(!index.is_program_candidate("新建文件夹/ATC"));
    // 只有压缩包的目录也不是候选（`.xp3` 才是 Kirikiri 指纹，`.zip` 不是）。
    index.insert("GalGema", listing(&[("pack.7z", 1)], &[]));
    assert!(!index.is_program_candidate("GalGema"));
}

// ───────────── 边界判定 ─────────────

/// 规划 §3.2 ① 的反例：`多娜多娜ver1.1\` 里有 exe，用户心里的程序是 `多娜多娜`。
///
/// `多娜多娜ver1.1` **没有引擎指纹**（实测它只有 `Version.txt`），
/// 而 `多娜多娜` 底下**只有它一个**程序 ⇒ 程序根是 `多娜多娜`。
///
/// 这条用例是"扫到含 exe 的目录就登记"这条错误路线的**变异防护**：
/// 一旦有人把程序根判成 exe 所在的那层，它立刻红。
#[test]
fn nested_engine_folder_without_fingerprint_yields_the_outer_program_root() {
    let mut index = DirIndex::new();
    index.insert("SLG", listing(&[], &["多娜多娜"]));
    index.insert("SLG/多娜多娜", listing(&[], &["多娜多娜ver1.1"]));
    index.insert(
        "SLG/多娜多娜/多娜多娜ver1.1",
        listing(&[("Game.exe", 4096), ("Version.txt", 4)], &[]),
    );
    let root = index.resolve_program_root("SLG/多娜多娜/多娜多娜ver1.1", "");
    assert_eq!(root.root, "SLG/多娜多娜", "程序根必须是用户心智里的那一层");
    assert_ne!(root.root, "SLG/多娜多娜/多娜多娜ver1.1");
    assert_eq!(root.kind, ProgramRootKind::Wrapped);
    assert_eq!(
        root.nested_dir.as_deref(),
        Some("多娜多娜ver1.1"),
        "引擎层要作为提示下沉（不自动下移）"
    );
}

#[test]
fn engine_fingerprint_wins_over_the_ancestor_walk() {
    // 指纹自带边界：exe 所在目录带 `UnityPlayer.dll` ⇒ 它就是程序根。
    let mut index = DirIndex::new();
    index.insert("SLG/多娜多娜", listing(&[], &["ver1.1"]));
    index.insert(
        "SLG/多娜多娜/ver1.1",
        listing(&[("Game.exe", 4096), ("UnityPlayer.dll", 1)], &[]),
    );
    let root = index.resolve_program_root("SLG/多娜多娜/ver1.1", "");
    assert_eq!(root.root, "SLG/多娜多娜/ver1.1");
    assert_eq!(root.kind, ProgramRootKind::Fingerprint);
    assert_eq!(root.nested_dir, None);
}

#[test]
fn sibling_grouping_keeps_the_exe_directory_as_the_program_root() {
    // 规划 §3.1 的 `ACT\`：12 个游戏目录平级。用户在这一层就看到每个游戏，
    // 因此"含 exe 的那一层"就是程序根，**不能**上移到 `ACT`。
    let mut index = DirIndex::new();
    index.insert("ACT", listing(&[], &["LostLife", "SiNiSistar"]));
    index.insert("ACT/LostLife", listing(&[("LostLife.exe", 4096)], &[]));
    index.insert("ACT/SiNiSistar", listing(&[], &["win"]));
    index.insert("ACT/SiNiSistar/win", listing(&[("Game.exe", 4096)], &[]));
    let root = index.resolve_program_root("ACT/LostLife", "");
    assert_eq!(root.root, "ACT/LostLife");
    assert_eq!(root.kind, ProgramRootKind::DirectExe);
    assert_eq!(root.nested_dir, None);
}

#[test]
fn a_lone_program_under_a_collection_keeps_its_own_root() {
    // `ACT` 下只有一个像程序的目录时，`ACT` 不是"程序集合"，
    // 而是"包了这一个程序"的目录 ⇒ 程序根是 `ACT`。
    let mut index = DirIndex::new();
    index.insert("ACT", listing(&[], &["OnlyGame"]));
    index.insert("ACT/OnlyGame", listing(&[("OnlyGame.exe", 4096)], &[]));
    let root = index.resolve_program_root("ACT/OnlyGame", "");
    assert_eq!(root.root, "ACT");
    assert_eq!(root.kind, ProgramRootKind::Wrapped);
    assert_eq!(root.nested_dir.as_deref(), Some("OnlyGame"));
}

/// **程序根是"最近的包住它的边界"**，而不是"探查范围根"。
///
/// `SLG/多娜多娜` 底下只有 `ver1.1` 一个像程序的目录 ⇒ 程序根是
/// `SLG/多娜多娜`（用户心智里的那一层），`ver1.1` 是引擎层。
/// 限定范围（`dirPrefix`）是"探到哪里"，**不是**"程序必须正好等于这一层"。
#[test]
fn program_root_never_goes_above_the_probe_root() {
    let mut index = DirIndex::new();
    index.insert("SLG/多娜多娜", listing(&[], &["ver1.1"]));
    index.insert("SLG/多娜多娜/ver1.1", listing(&[("Game.exe", 4096)], &[]));
    let root = index.resolve_program_root("SLG/多娜多娜/ver1.1", "SLG/多娜多娜");
    assert_eq!(root.root, "SLG/多娜多娜");
    assert_eq!(root.kind, ProgramRootKind::Wrapped);
    assert_eq!(root.nested_dir.as_deref(), Some("ver1.1"));
}

/// **探查范围根之外不会被推荐成程序根**：范围是"探到哪里"的上界，
/// 程序根必须在范围之内（否则用户登记的路径会跑到范围外）。
#[test]
fn the_program_root_never_escapes_the_probe_scope() {
    let mut index = DirIndex::new();
    index.insert("SLG", listing(&[], &["多娜多娜"]));
    index.insert("SLG/多娜多娜", listing(&[], &["ver1.1"]));
    index.insert("SLG/多娜多娜/ver1.1", listing(&[("Game.exe", 4096)], &[]));
    // 范围是 `SLG` → 父目录 `SLG/多娜多娜` 在范围**之内**，可以当程序根。
    let root = index.resolve_program_root("SLG/多娜多娜/ver1.1", "SLG");
    assert_eq!(root.root, "SLG/多娜多娜");
    assert_eq!(root.kind, ProgramRootKind::Wrapped);
    // 范围就是 exe 所在那层 → 它的父目录**在范围之外**，不能当程序根。
    let root = index.resolve_program_root("SLG/多娜多娜/ver1.1", "SLG/多娜多娜/ver1.1");
    assert_eq!(
        root.root, "SLG/多娜多娜/ver1.1",
        "程序根不得越出用户给的范围"
    );
    assert_eq!(root.kind, ProgramRootKind::DirectExe);
}

/// **深度预算必须覆盖实测语料里 exe 的深度**（2026-12-10 真机实测）。
///
/// `F:\YX` 的实测数据：含 exe 的目录深度分布 `{2:55, 3:45, 4:18, 5:19, 6:20, 7:4}`，
/// 共 161 个——**第 4 层及以下就有 61 个**被原来的 3 层预算漏掉。
///
/// 漏掉的后果**不只是少报几个候选**：扫描器的剪枝判据用的是**同一个预算**，
/// 于是那些目录被当成普通目录，其内部的素材图被**逐张索引**
/// （实测 `demo\爱丽丝的摇篮` 一处 752 行、`demo\棘罪修女` 218 行垃圾）。
///
/// 这条用例钉住"预算不能被调回一个浅值"——它守的正是那次实测修掉的缺陷。
#[test]
fn the_depth_budget_covers_the_measured_exe_depths_of_the_real_material() {
    // 用一个**运行期**读到的值参与比较：写成 `assert!(CANDIDATE_MAX_DEPTH >= 6)`
    // 会被 clippy 判成"常量断言"（它在编译期已知），而这条用例的价值恰恰是
    // **盯着那个常量别被调浅**——编译期已知不代表它不会被改。
    let budget = std::hint::black_box(CANDIDATE_MAX_DEPTH);
    assert!(
        budget >= 6,
        "候选深度预算（{budget}）浅于实测语料的 exe 深度（最深 7 层）——\
         剪枝会失效，程序目录的内部素材会被逐张索引"
    );
}

/// **源根登记不了**：空相对路径会被 `program.register` 的 `normalize_rel` 拒绝，
/// 因此程序根**不能**是空串——那等于把用户指向一个登记不了的目录。
#[test]
fn the_source_root_itself_is_never_the_program_root() {
    let mut index = DirIndex::new();
    index.insert("", listing(&[], &["Game"]));
    index.insert("Game", listing(&[("Game.exe", 4096)], &[]));
    let root = index.resolve_program_root("Game", "");
    assert_eq!(root.root, "Game", "程序根不能是空串（登记不了）");
    assert_eq!(root.kind, ProgramRootKind::DirectExe);
}

/// **引擎层提示指的是程序根的直接子目录**（旧实现的口径）：
/// 程序根 = `X\Y`、exe 在 `X\Y\Z\` 时，报出的是 `Z`（根的直接子目录），
/// 而不是 exe 所在目录的末段在更深一层时的别的东西。
#[test]
fn nested_hint_names_the_layer_directly_under_the_program_root() {
    let mut index = DirIndex::new();
    index.insert("X", listing(&[], &["Y"]));
    index.insert("X/Y", listing(&[], &["Z"]));
    index.insert("X/Y/Z", listing(&[("Game.exe", 4096)], &[]));
    let root = index.resolve_program_root("X/Y/Z", "");
    // `X/Y` 只包了这一个程序 ⇒ 程序根是 `X/Y`（"最近的包住它的边界"）。
    assert_eq!(root.root, "X/Y");
    assert_eq!(root.nested_dir.as_deref(), Some("Z"));
}

#[test]
fn scope_matching_is_prefix_semantics() {
    // 与 `hp-pathrule` 的排除前缀同口径：`a/b` 命中 `a/b` 与 `a/b/...`，
    // 但**不**命中 `a/bc`。
    assert!(is_within_scope("a/b", "a/b"));
    assert!(is_within_scope("a/b/c", "a/b"));
    assert!(!is_within_scope("a/bc", "a/b"));
    assert!(!is_within_scope("a", "a/b"));
    // 空范围根 = 整个源根，命中一切。
    assert!(is_within_scope("", ""));
    assert!(is_within_scope("anything/deep", ""));
}

#[test]
fn parent_and_join_helpers_handle_the_source_root() {
    assert_eq!(parent_of(""), None);
    assert_eq!(parent_of("a").as_deref(), Some(""));
    assert_eq!(parent_of("a/b").as_deref(), Some("a"));
    assert_eq!(join_relative("", "a"), "a");
    assert_eq!(join_relative("a", "b"), "a/b");
    assert_eq!(path_tail("a/b"), Some("b"));
    assert_eq!(path_tail("a"), Some("a"));
    assert_eq!(path_tail(""), None);
}

// ───────────── 单目录判定（扫描器用） ─────────────

/// 扫描器用的"裸 listing"判定必须与 `DirIndex` 的判定**逐条一致**。
///
/// 这是本轮新增的那条线的核心不变量：同一个目录，
/// 候选面板（`DirIndex` 口径）与扫描器（`listing` 口径）必须给出**同一个**答案。
/// 两处若漂移，后果是"候选面板说这是程序、扫描器却把它的内部全索引了"。
#[test]
fn listing_judgement_matches_the_dir_index_judgement() {
    /// 一条用例：`(标签, 文件名与字节数, 子目录名)`。
    type Case = (&'static str, Vec<(&'static str, u64)>, Vec<&'static str>);
    let cases: Vec<Case> = vec![
        ("空目录", vec![], vec![]),
        ("只有压缩包", vec![("pack.7z", 1)], vec![]),
        ("有 exe", vec![("Game.exe", 4096)], vec![]),
        (
            "有黑名单 exe",
            vec![("UnityCrashHandler64.exe", 10)],
            vec![],
        ),
        ("有指纹文件", vec![("UnityPlayer.dll", 1)], vec![]),
        ("有指纹目录", vec![], vec!["MonoBleedingEdge"]),
        ("有 xp3", vec![("data.xp3", 1)], vec![]),
        ("普通图片目录", vec![("a.jpg", 1), ("b.png", 2)], vec![]),
    ];
    for (label, files, subdirs) in cases {
        let listing = listing(&files, &subdirs);
        let mut index = DirIndex::new();
        index.insert("", listing.clone());
        assert_eq!(
            listing_is_program_candidate(&listing),
            index.is_program_candidate(""),
            "{label} 的两种判据必须一致"
        );
    }
}

/// 普通图片目录**不得**被误判成程序候选——这是"第三档不得误伤普通目录"的根。
#[test]
fn ordinary_media_directories_are_not_program_candidates() {
    let listing = listing(&[("a.jpg", 1), ("b.png", 2), ("c.mp4", 3)], &["sub"]);
    assert!(!listing_is_program_candidate(&listing));
}

/// 枚举采样的口径：只留 `.exe` / `*.xp3` / 引擎指纹名，其余**连名字都不留**。
#[test]
fn listing_from_entries_keeps_only_relevant_names() {
    let entries = vec![
        Ok(("Game.exe".to_string(), false, 4096)),
        Ok(("UnityPlayer.dll".to_string(), false, 1)),
        Ok(("data.xp3".to_string(), false, 2)),
        Ok(("photo.jpg".to_string(), false, 3)),
        Ok(("subdir".to_string(), true, 0)),
    ];
    let listing = DirListing::from_entries(entries);
    let mut names: Vec<&str> = listing.files.iter().map(|f| f.name.as_str()).collect();
    names.sort_unstable();
    assert_eq!(
        names,
        vec!["Game.exe", "UnityPlayer.dll", "data.xp3"],
        "只留相关名字（其余不留，避免大目录把枚举结果变成内存问题）"
    );
    assert_eq!(listing.subdirs, vec!["subdir".to_string()]);
}

/// 枚举失败（`read_dir` 报错）不该让整次扫描崩掉：那些条目**直接略过**。
#[test]
fn listing_from_entries_skips_failed_entries() {
    let entries = vec![
        Err(std::io::Error::other("boom")),
        Ok(("Game.exe".to_string(), false, 4096)),
    ];
    let listing = DirListing::from_entries(entries);
    assert_eq!(listing.files.len(), 1);
    assert_eq!(listing.files[0].name, "Game.exe");
}
