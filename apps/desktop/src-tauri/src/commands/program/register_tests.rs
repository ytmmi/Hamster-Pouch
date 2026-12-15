use super::*;

#[test]
fn display_name_falls_back_to_dir_tail_and_never_empty() {
    let row = sample_row("Games/Alice");
    assert_eq!(program_display_name(&row, None), "Alice");
    // 显示名优先。
    let ext = ProgramRow {
        file_id: row.id.as_str().to_string(),
        exe_relative_path: None,
        alt_launches_json: None,
        version: None,
        version_source: None,
        display_name: Some("爱丽丝".into()),
        description: None,
        cover_file_name: None,
        icon_status: 0,
        launch_count: 0,
        total_run_seconds: 0,
        last_launched_at: None,
        created_at: "0".into(),
        updated_at: "0".into(),
        scan_scope: hp_core::ProgramScanScope::None,
    };
    assert_eq!(program_display_name(&row, Some(&ext)), "爱丽丝");
    // 纯空白显示名不采信（历史行可能有几个空格）。
    let blank = ProgramRow {
        display_name: Some("   ".into()),
        ..ext.clone()
    };
    assert_eq!(program_display_name(&row, Some(&blank)), "Alice");
}

#[test]
fn version_is_derived_from_dirname_only_when_recognisable() {
    // 实测语料（规划 §3.2 ④）：这三个都能抽出。
    assert_eq!(
        derive_version_from_name("SLG/异星冒险v1.03").as_deref(),
        Some("1.03")
    );
    assert_eq!(
        derive_version_from_name("demo/背德的四重奏_v1.02").as_deref(),
        Some("1.02")
    );
    assert_eq!(
        derive_version_from_name("ACT/LostLife_1.52").as_deref(),
        Some("1.52")
    );
    assert_eq!(
        derive_version_from_name("SLG/夏ノ音 GalHome_1.04").as_deref(),
        Some("1.04")
    );
    // `Train45` 的 45 不是版本号（那是名字的一部分）：抽不出来就是抽不出来。
    assert_eq!(derive_version_from_name("demo/Train45"), None);
    // 大多数目录什么都没有。
    assert_eq!(derive_version_from_name("RPG/苍魔锻造"), None);
}

#[test]
fn relative_path_normalisation_rejects_escapes() {
    assert_eq!(normalize_rel("/Games/Alice/").unwrap(), "Games/Alice");
    assert_eq!(normalize_rel("Games\\Alice").unwrap(), "Games/Alice");
    assert!(normalize_rel("").is_err());
    assert!(normalize_rel("../etc").is_err());
    assert!(normalize_rel("E:/Games").is_err());
}

#[test]
fn exe_relative_validation_rejects_absolute_and_parent_escapes() {
    let dir = tempfile::tempdir().expect("临时目录");
    let p = dir.path();
    std::fs::write(p.join("Game.exe"), b"x").unwrap();
    assert!(validate_exe_relative(p, "Game.exe").is_ok());
    // 绝对路径 / 上跳 / 不存在的文件都拒绝。
    assert!(validate_exe_relative(p, "E:/other/Game.exe").is_err());
    assert!(validate_exe_relative(p, "../Game.exe").is_err());
    assert!(validate_exe_relative(p, "Missing.exe").is_err());
    // 目录也不算"是文件"。
    std::fs::create_dir(p.join("sub")).unwrap();
    assert!(validate_exe_relative(p, "sub").is_err());
}

#[test]
fn launch_items_put_main_exe_first_and_skip_duplicates() {
    let ext = ProgramRow {
        file_id: "f1".into(),
        exe_relative_path: Some("Game.exe".into()),
        alt_launches_json: Some(
            r#"[{"path":"Game.exe"},{"path":"Bin/Game_CN.exe","label":"中文版"}]"#.into(),
        ),
        version: None,
        version_source: None,
        display_name: None,
        description: None,
        cover_file_name: None,
        icon_status: 0,
        launch_count: 0,
        total_run_seconds: 0,
        last_launched_at: None,
        created_at: "0".into(),
        updated_at: "0".into(),
        scan_scope: hp_core::ProgramScanScope::None,
    };
    let items = program_launch_items(Some(&ext));
    assert_eq!(items.len(), 2, "备用项里重复主 exe 的条目要被跳过");
    assert_eq!(items[0].path, "Game.exe");
    assert_eq!(items[1].label, "中文版");
}

#[test]
fn malformed_alt_launches_json_does_not_break_the_detail() {
    // 一条脏 JSON 不该让整个档案打不开。
    let ext = ProgramRow {
        file_id: "f1".into(),
        exe_relative_path: Some("Game.exe".into()),
        alt_launches_json: Some("not json".into()),
        version: None,
        version_source: None,
        display_name: None,
        description: None,
        cover_file_name: None,
        icon_status: 0,
        launch_count: 0,
        total_run_seconds: 0,
        last_launched_at: None,
        created_at: "0".into(),
        updated_at: "0".into(),
        scan_scope: hp_core::ProgramScanScope::None,
    };
    let items = program_launch_items(Some(&ext));
    assert_eq!(items.len(), 1, "主 exe 仍然在，脏 JSON 被静默跳过");
}

fn sample_row(rel: &str) -> hp_core::FileIndexRow {
    hp_core::FileIndexRow {
        id: hp_core::FileId::generate(),
        source_id: hp_core::SourceId::generate(),
        relative_path: rel.into(),
        media_type: MediaType::Program,
        marks: Vec::new(),
        content_hash: None,
        content_hash_algo: None,
        content_hash_algo_version: None,
        perceptual_hash: None,
        perceptual_hash_algo: None,
        perceptual_hash_algo_version: None,
        size: 0,
        mtime: "0".into(),
        width: None,
        height: None,
        scan_time: "0".into(),
        verify_status: hp_core::VerifyStatus::Ok,
        thumb_status: hp_core::ThumbStatus::NotGenerated,
        missing_status: 0,
        media_info_json: None,
    }
}

/// `ProgramItem.size` 必须取**目录项自身**的字节数（`files.size`），
/// 而不是某个聚合值——它是 D266 新增的排序键 `size` 的数据来源。
///
/// 这条断言的存在理由：`size` 落在 `files` 上（不在 `programs` 扩展行），
/// 而 `program_item_of` 的两个入参**都能提供**一个叫 size 的东西
/// （扩展行没有，但"顺手加一列"这种改动很容易把它接到别的聚合计上）。
/// 接错了不会报错，只会让"按体积排序"排出一个与磁盘无关的顺序。
#[test]
fn program_item_size_comes_from_the_directory_entry_not_an_aggregate() {
    let mut row = sample_row("Games/Alice");
    row.size = 4096;
    let item = program_item_of(&row, None);
    assert_eq!(item.size, 4096);
    // 缺扩展行时（"只登记、未配置"的合法状态）size 照常给出——
    // 它来自 `files`，与有没有 `programs` 行无关。
    assert!(item.exe_relative_path.is_none());
}

#[test]
fn derive_version_supports_ver_upper_v_and_renpy_pc_suffix() {
    assert_eq!(
        derive_version_from_name("SLG/多娜多娜ver1.1").as_deref(),
        Some("1.1")
    );
    assert_eq!(
        derive_version_from_name("Games/Game V2").as_deref(),
        Some("2")
    );
    assert_eq!(
        derive_version_from_name("Games/MyGame-1.0-pc").as_deref(),
        Some("1.0")
    );
    assert_eq!(derive_version_from_name("Games/Train45"), None);
}
