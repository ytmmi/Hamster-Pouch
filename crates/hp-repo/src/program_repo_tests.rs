use super::*;

/// 建一个临时仓库库并插入一条程序代表行（其余用例据此测扩展行读写）。
fn db_with_program() -> (RepoDb, String, tempfile::TempDir) {
    let dir = tempfile::tempdir().expect("创建临时目录失败");
    let path = dir.path().join("repo.db");
    let db = RepoDb::create(&path, "程序仓库").expect("建库失败");
    let source_id = "s1";
    db.conn()
        .execute(
            "INSERT INTO sources (id, repo_id, local_path, alias, parent_source_id, mounted, mounted_at) \
             VALUES (?1, 'r1', 'E:/media', NULL, NULL, 1, ?2)",
            params![source_id, now_iso()],
        )
        .expect("插入源");
    let file_id = "f1";
    db.conn()
        .execute(
            "INSERT INTO files (id, source_id, relative_path, media_type, subtype, \
                 content_hash, content_hash_algo, content_hash_algo_version, \
                 perceptual_hash, perceptual_hash_algo, perceptual_hash_algo_version, \
                 size, mtime, scan_time, verify_status, thumb_status, missing_status, media_info_json, \
                 width, height) \
             VALUES (?1, ?2, 'Games/Alice', 'program', NULL, \
                 NULL, NULL, NULL, NULL, NULL, NULL, 0, ?3, ?3, 'ok', 0, 0, NULL, NULL, NULL)",
            params![file_id, source_id, now_iso()],
        )
        .expect("插入程序行");
    (db, file_id.to_string(), dir)
}

#[test]
fn register_is_idempotent_and_does_not_clobber_user_values() {
    // 重复登记不得把用户手填的值打回登记参数（"重复点一下按钮，数据没了"）。
    let (mut db, file_id, _dir) = db_with_program();
    let first = NewProgram {
        file_id: file_id.clone(),
        display_name: Some("爱丽丝".into()),
        exe_relative_path: Some("Game.exe".into()),
        alt_launches_json: None,
        version: Some("1.0".into()),
        version_source: Some("dirname".into()),
    };
    db.register_program(&first).expect("首次登记");
    db.update_program(
        &file_id,
        &ProgramPatch {
            version: Some(Some("1.2".into())),
            version_source: Some(Some("manual".into())),
            ..ProgramPatch::default()
        },
    )
    .expect("改版本");

    let second = NewProgram {
        file_id: file_id.clone(),
        display_name: Some("另一个名字".into()),
        exe_relative_path: Some("Other.exe".into()),
        alt_launches_json: None,
        version: Some("9.9".into()),
        version_source: Some("dirname".into()),
    };
    let row = db.register_program(&second).expect("重复登记");
    assert_eq!(row.version.as_deref(), Some("1.2"), "手填版本不得被覆盖");
    assert_eq!(row.version_source.as_deref(), Some("manual"));
    assert_eq!(
        row.display_name.as_deref(),
        Some("爱丽丝"),
        "显示名不得被覆盖"
    );
    assert_eq!(row.exe_relative_path.as_deref(), Some("Game.exe"));
}

#[test]
fn program_row_is_optional_after_registering_only_the_files_row() {
    // `programs` 行不存在 = "已登记但未配置"，是合法状态而不是坏数据。
    let (db, file_id, _dir) = db_with_program();
    assert_eq!(db.get_program(&file_id).expect("查询"), None);
}

#[test]
fn patch_distinguishes_untouched_from_cleared() {
    let (mut db, file_id, _dir) = db_with_program();
    db.register_program(&NewProgram {
        file_id: file_id.clone(),
        display_name: Some("名字".into()),
        exe_relative_path: None,
        alt_launches_json: None,
        version: Some("1.0".into()),
        version_source: Some("manual".into()),
    })
    .expect("登记");

    // `None` = 不动：只改 description，版本必须原样留着。
    db.update_program(
        &file_id,
        &ProgramPatch {
            description: Some(Some("简介".into())),
            ..ProgramPatch::default()
        },
    )
    .expect("改简介");
    let row = db.get_program(&file_id).unwrap().unwrap();
    assert_eq!(row.version.as_deref(), Some("1.0"));

    // `Some(None)` = 清空。
    db.update_program(
        &file_id,
        &ProgramPatch {
            version: Some(None),
            ..ProgramPatch::default()
        },
    )
    .expect("清版本");
    let row = db.get_program(&file_id).unwrap().unwrap();
    assert_eq!(row.version, None, "Some(None) 必须真的写 NULL");
    assert_eq!(row.version_source.as_deref(), Some("manual"), "其它列不动");
}

#[test]
fn launch_count_counts_at_start_but_duration_waits_for_settlement() {
    let (mut db, file_id, _dir) = db_with_program();
    db.register_program(&NewProgram {
        file_id: file_id.clone(),
        display_name: None,
        exe_relative_path: Some("Game.exe".into()),
        alt_launches_json: None,
        version: None,
        version_source: None,
    })
    .expect("登记");

    let run = db.start_program_run(&file_id).expect("启动");
    let row = db.get_program(&file_id).unwrap().unwrap();
    assert_eq!(row.launch_count, 1, "启动次数在启动那一刻就确定");
    assert_eq!(row.total_run_seconds, 0, "时长要等结算");
    assert!(row.last_launched_at.is_some());

    // 结算幂等：同一条明细两次结算只加一次时长。
    assert!(db.settle_program_run(&run.id, 120).expect("结算"));
    assert!(!db.settle_program_run(&run.id, 120).expect("重复结算"));
    let row = db.get_program(&file_id).unwrap().unwrap();
    assert_eq!(row.total_run_seconds, 120, "重复结算不得翻倍");
}

#[test]
fn unsettled_session_is_estimated_by_the_longest_settled_one() {
    // 裁决 6：按"已记录到的最长会话"估一个值，并落 estimated = 1。
    let (mut db, file_id, _dir) = db_with_program();
    db.register_program(&NewProgram {
        file_id: file_id.clone(),
        display_name: None,
        exe_relative_path: None,
        alt_launches_json: None,
        version: None,
        version_source: None,
    })
    .expect("登记");

    // 三次已结算会话：60 / 300 / 120 ⇒ 最长 300。
    for secs in [60i64, 300, 120] {
        let run = db.start_program_run(&file_id).expect("启动");
        assert!(db.settle_program_run(&run.id, secs).expect("结算"));
    }
    assert_eq!(db.program_estimated_seconds(&file_id).unwrap(), 300);

    // 一条未结算会话（模拟应用被强杀）→ 按 300 估。
    let killed = db.start_program_run(&file_id).expect("启动");
    assert_eq!(
        db.list_unsettled_run_ids(&file_id).unwrap(),
        vec![killed.id.clone()]
    );
    let est = db
        .settle_program_run_estimated(&killed.id)
        .expect("估值结算");
    assert_eq!(est, Some(300), "估值必须等于最长实测会话");
    let runs = db.list_program_runs(&file_id, 10).expect("明细");
    let settled = runs.iter().find(|r| r.id == killed.id).unwrap();
    assert_eq!(settled.estimated, 1, "估值必须落 estimated = 1");
    assert_eq!(settled.seconds, Some(300));
    // 累计时长含这一次估值。
    assert_eq!(
        db.get_program(&file_id).unwrap().unwrap().total_run_seconds,
        60 + 300 + 120 + 300
    );
}

#[test]
fn first_launch_killed_estimates_zero_instead_of_borrowing() {
    // 一条已结算会话都没有时回落为 0（不借别的东西充数），仍标 estimated = 1。
    let (mut db, file_id, _dir) = db_with_program();
    db.register_program(&NewProgram {
        file_id: file_id.clone(),
        display_name: None,
        exe_relative_path: None,
        alt_launches_json: None,
        version: None,
        version_source: None,
    })
    .expect("登记");
    let killed = db.start_program_run(&file_id).expect("启动");
    assert_eq!(
        db.settle_program_run_estimated(&killed.id).unwrap(),
        Some(0)
    );
    let runs = db.list_program_runs(&file_id, 10).unwrap();
    assert_eq!(runs[0].seconds, Some(0));
    assert_eq!(runs[0].estimated, 1);
}

#[test]
fn program_root_prefixes_come_from_registered_rows_only() {
    // 剪枝判据 = "已登记的程序根"，**不是**"扫到 exe 就剪枝"（规划 §10.3）。
    let (mut db, file_id, _dir) = db_with_program();
    assert_eq!(
        db.program_root_prefixes("s1").expect("取程序根"),
        vec!["Games/Alice".to_string()]
    );
    // 取消登记（删 `files` 代表行）后立刻恢复递归（同一处判据，天然跟随登记状态）。
    // `delete_files` 会沿着 `purge_repo::DERIVED_TABLES` 把 `programs` / `program_runs`
    // 一起带走——这就是两张新表必须登记在那张清单里的直接收益。
    assert_eq!(db.delete_files(&[file_id]).expect("删代表行"), 1);
    assert!(db.program_root_prefixes("s1").unwrap().is_empty());
}

/// D264：目录树要用的那份清单**多带一列 id**（「取消登记」命令要的正是它），
/// 且与 `program_root_prefixes` **同一批行**——两份清单若漂移，
/// 界面就会给一个没有 id 的程序节点显示「取消登记」。
#[test]
fn program_root_entries_carry_the_file_id_alongside_the_path() {
    let (mut db, file_id, _dir) = db_with_program();
    let entries = db.program_root_entries("s1").expect("取程序根");
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].0, "Games/Alice");
    assert_eq!(entries[0].1, file_id, "id 必须是程序行的 id");
    // 与只取路径的那份**逐条一致**（同一处判据、同一批行）。
    let paths: Vec<String> = db.program_root_prefixes("s1").expect("取程序根");
    let from_entries: Vec<String> = entries.into_iter().map(|(p, _)| p).collect();
    assert_eq!(from_entries, paths);
    // 取消登记后两份都空。
    db.delete_files(&[file_id]).expect("删代表行");
    assert!(db.program_root_entries("s1").unwrap().is_empty());
}

#[test]
fn summary_is_recomputed_from_runs_not_from_the_snapshot_columns() {
    let (mut db, file_id, _dir) = db_with_program();
    db.register_program(&NewProgram {
        file_id: file_id.clone(),
        display_name: None,
        exe_relative_path: None,
        alt_launches_json: None,
        version: None,
        version_source: None,
    })
    .expect("登记");
    let a = db.start_program_run(&file_id).expect("启动");
    db.settle_program_run(&a.id, 100).expect("结算");
    let b = db.start_program_run(&file_id).expect("启动");
    db.settle_program_run(&b.id, 40).expect("结算");

    let summary = db.program_run_summary(&file_id).expect("聚合");
    assert_eq!(summary.launch_count, 2);
    assert_eq!(summary.total_run_seconds, 140);
    assert_eq!(summary.longest_settled_seconds, Some(100));
}
