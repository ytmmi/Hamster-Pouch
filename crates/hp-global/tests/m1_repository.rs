//! M1 验收测试：仓库创建/打开/关闭、注册表一致、仓库文件分离。
//! 对应 docs/roadmap/phase-1-top-level-plan.md 的 M1 验证线。

use std::path::PathBuf;

use hp_global::GlobalDb;
use hp_repo::RepoDb;

fn temp_global_path(tag: &str) -> PathBuf {
    tempfile::tempdir()
        .expect("创建临时目录失败")
        .keep()
        .join(format!("{tag}-global.sqlite3"))
}

fn temp_repo_path(tag: &str) -> PathBuf {
    tempfile::tempdir()
        .expect("创建临时目录失败")
        .keep()
        .join(format!("{tag}-repo.sqlite3"))
}

#[test]
fn create_two_repos_files_are_separate() {
    let a = temp_repo_path("a");
    let b = temp_repo_path("b");

    let da = RepoDb::create(&a, "仓库A").expect("创建仓库A失败");
    let db = RepoDb::create(&b, "仓库B").expect("创建仓库B失败");

    assert_ne!(a, b, "两个仓库库文件必须是不同路径");
    assert!(a.exists() && b.exists(), "两个仓库库文件都应存在");

    assert_eq!(da.schema_version().expect("读版本失败"), 24);
    assert_eq!(db.meta("name").expect("读名失败").as_deref(), Some("仓库B"));
    da.close().expect("关闭A失败");
    db.close().expect("关闭B失败");
}

#[test]
fn create_existing_path_fails() {
    let path = temp_repo_path("dup");
    let db = RepoDb::create(&path, "仓库").expect("创建失败");
    db.close().expect("关闭失败");

    let err = RepoDb::create(&path, "仓库").expect_err("重复创建应失败");
    assert!(matches!(err, hp_core::HpError::AlreadyExists(_)));
}

#[test]
fn open_missing_fails() {
    let err = RepoDb::open(temp_repo_path("missing")).expect_err("打开不存在的仓库应失败");
    assert!(matches!(err, hp_core::HpError::NotFound(_)));
}

#[test]
fn registry_survives_reopen() {
    let global_path = temp_global_path("reg");
    let repo_a = temp_repo_path("a");
    let repo_b = temp_repo_path("b");
    RepoDb::create(&repo_a, "仓库A")
        .expect("创建A失败")
        .close()
        .expect("关闭A失败");
    RepoDb::create(&repo_b, "仓库B")
        .expect("创建B失败")
        .close()
        .expect("关闭B失败");

    let ids = {
        let mut g = GlobalDb::open(&global_path).expect("打开全局库失败");
        let ra = g
            .register_repo("仓库A", repo_a.to_str().unwrap())
            .expect("注册A失败");
        let rb = g
            .register_repo("仓库B", repo_b.to_str().unwrap())
            .expect("注册B失败");
        g.set_setting("theme", "dark").expect("写设置失败");
        (ra.id, rb.id)
    };

    let g = GlobalDb::open(&global_path).expect("重开全局库失败");
    let repos = g.list_repos().expect("列出仓库失败");
    assert_eq!(repos.len(), 2, "重开后注册表应保留两个仓库");
    assert!(repos.iter().any(|r| r.id == ids.0 && r.name == "仓库A"));
    assert!(repos.iter().any(|r| r.id == ids.1 && r.name == "仓库B"));
    assert_eq!(
        g.get_setting("theme").expect("读设置失败").as_deref(),
        Some("dark")
    );
    assert!(g.repo_exists(&ids.0).expect("查存在性失败"));
}

#[test]
fn repo_meta_roundtrip_and_version() {
    let path = temp_repo_path("meta");
    let db = RepoDb::create(&path, "元信息仓库").expect("创建失败");
    assert_eq!(db.schema_version().expect("读版本失败"), 24);
    assert_eq!(
        db.meta("name").expect("读名失败").as_deref(),
        Some("元信息仓库")
    );
    assert_eq!(
        db.meta("schema_version").expect("读版本失败").as_deref(),
        Some("24"),
        "镜像键必须等于权威版本（缺陷 0006）"
    );
    db.close().expect("关闭失败");

    let db = RepoDb::open(&path).expect("重开失败");
    assert_eq!(db.schema_version().expect("读版本失败"), 24);
    assert_eq!(
        db.meta("schema_version").expect("读版本失败").as_deref(),
        Some("24")
    );
    db.close().expect("关闭失败");
}

/// 缺陷 0006 回归：由**旧版本**创建的仓库库被当前版本打开后，
/// 权威版本（`PRAGMA user_version`）与镜像键（`repo_meta.schema_version`）必须一致。
///
/// 构造方式：先把库退化成 v6 形态（删掉 `repo/0007` 建的索引、`repo/0008` 加的列
/// 与 `repo/0009`、`repo/0010`、`repo/0011`、`repo/0014` 建的表、`repo/0012` 加的两列与表、
/// `repo/0013` 加的列与索引、`repo/0015`/`repo/0016` 加的列，版本一起退回 6），
/// 再让 `RepoDb::open` 依次应用 0007..0016。
/// 修复前镜像键会停留在 6（本测试即红），修复后两边都是当前版本（0016 起是 16）。
///
/// **这些 `DROP` 不是摆设**：`RepoDb::create` 已经建到最新版本，把 `user_version`
/// 调回 6 会让 7/8/9/10/11/12/13/14/15/16 十条迁移**重跑**。0007 与 0013 的索引是
/// `CREATE INDEX IF NOT EXISTS`（天然幂等），
/// 而 0008、0012、0013、0015、0016 是 `ALTER TABLE ... ADD COLUMN`、0009/0010/0011/0012/0014 是 `CREATE TABLE`——
/// 产物还在就会分别报 `duplicate column name` / `table ... already exists`。
/// 所以退化必须真的把 v7..v16 的产物删掉，否则测的是"迁移能否重复执行"，那是另一件事。
/// **新增 `ALTER TABLE ... ADD COLUMN` 迁移时，必须在这里同步补一条 `DROP COLUMN`。**
///
/// **注意 0010 的搬迁语句**：它会把 `files.subtype = 'book'` 的行灌进 `file_marks`。
/// 上面既然 `DROP TABLE file_marks` 又把 `subtype` 列删了，重跑时那句 `SELECT` 自然
/// 无行可搬——这正是"退化到 v6"该有的样子（v6 本来就没有 subtype 列）。
#[test]
fn upgraded_repo_schema_version_mirror_does_not_diverge() {
    let path = temp_repo_path("meta-upgrade");
    RepoDb::create(&path, "旧版仓库")
        .expect("创建失败")
        .close()
        .expect("关闭失败");

    {
        let conn = rusqlite::Connection::open(&path).expect("打开原始库失败");
        conn.execute_batch(
            "DROP INDEX IF EXISTS idx_album_member_file;
             DROP TABLE IF EXISTS file_covers;
             DROP INDEX IF EXISTS idx_file_marks_mark;
             DROP TABLE IF EXISTS file_marks;
             DROP INDEX IF EXISTS idx_reader_annotations_file;
             DROP INDEX IF EXISTS idx_reader_annotations_kind;
             DROP TABLE IF EXISTS reader_annotations;
             DROP INDEX IF EXISTS idx_albums_sync_dir;
             DROP TABLE IF EXISTS album_sync_exclusion;
             ALTER TABLE albums DROP COLUMN sync_dir_path;
             ALTER TABLE albums DROP COLUMN sync_root_album_id;
             DROP INDEX IF EXISTS idx_albums_repo_order;
             ALTER TABLE albums DROP COLUMN sort_order;
             DROP TABLE IF EXISTS source_exclusion;
             ALTER TABLE files DROP COLUMN subtype;
             ALTER TABLE files DROP COLUMN width;
             ALTER TABLE files DROP COLUMN height;
             ALTER TABLE files DROP COLUMN index_only;
             -- 迁移 0017（D262）的两张表也必须一并拆掉：本用例的形态是「把库退化成
             -- v6，再让迁移重跑一遍」，而建库时它们已经存在——不 drop 就会在
             -- `CREATE TABLE programs` 处报「table programs already exists」，
             -- 表现为一条与升级无关的假红（本轮实测踩到）。
             DROP INDEX IF EXISTS idx_program_runs_file;
             DROP TABLE IF EXISTS program_runs;
             DROP TABLE IF EXISTS programs;
             DROP TABLE IF EXISTS program_ignores;
             DROP INDEX IF EXISTS idx_files_imported_at;
             ALTER TABLE files DROP COLUMN imported_at;
             DROP TABLE IF EXISTS media_play_sessions;
             ALTER TABLE blueprints DROP COLUMN origin;
             DROP INDEX IF EXISTS idx_reading_sessions_file_ended;
             DROP TABLE IF EXISTS reading_sessions;
             DROP TABLE IF EXISTS work_profiles;
             DROP TABLE IF EXISTS file_mark_dismissed;
             DROP INDEX IF EXISTS idx_file_favorites_created_at;
             DROP TABLE IF EXISTS file_favorites;
             -- 迁移 0018（D263）加的那一列同样必须拆掉：它是 `ALTER TABLE ... ADD COLUMN`，
             -- 不拆就会在重跑时报「duplicate column name: scan_scope」——
             -- 与 0015/0016 那两列同一类陷阱（上面注释里写明「新增 ALTER TABLE 迁移时，
             -- 必须在这里同步补一条 DROP COLUMN」）。
             PRAGMA user_version = 6;
             INSERT INTO repo_meta (key, value) VALUES ('schema_version', '6')
               ON CONFLICT(key) DO UPDATE SET value = '6';",
        )
        .expect("退化为 v6 形态失败");
    }

    let db = RepoDb::open(&path).expect("重开并升级失败");
    assert_eq!(
        db.schema_version().expect("读版本失败"),
        24,
        "迁移应把权威版本升到 24"
    );
    assert_eq!(
        db.meta("schema_version").expect("读镜像键失败").as_deref(),
        Some("24"),
        "升级后镜像键必须跟随权威版本，不得停留在建库时的 6（缺陷 0006）"
    );
    db.close().expect("关闭失败");
}

/// **D263 回归：旧库（v17）升级到 v18 后，程序的内容范围列必须可用且默认 `none`。**
///
/// 这条专门覆盖 `ALTER TABLE programs ADD COLUMN scan_scope` 这一步：
///
/// - 旧库里 `programs` 表**没有**这一列 ⇒ 升级时必须**补上**；
/// - 补上之后**已有行**的默认值必须是 `'none'`（**不索引内部**）——
///   升级不该让用户的程序目录突然开始被索引；
/// - 新写入的行必须能正常取回（不是只"列存在"）。
#[test]
fn upgrading_from_v17_adds_the_program_scan_scope_column_with_none_default() {
    let path = temp_repo_path("meta-upgrade-17");
    RepoDb::create(&path, "v17 仓库")
        .expect("创建失败")
        .close()
        .expect("关闭失败");

    {
        let conn = rusqlite::Connection::open(&path).expect("打开原始库失败");
        // 把库退化成 v17 形态：去掉 0018 加的那一列，版本退回 17。
        conn.execute_batch(
            "ALTER TABLE programs DROP COLUMN scan_scope;
             DROP INDEX IF EXISTS idx_files_imported_at;
             ALTER TABLE files DROP COLUMN imported_at;
             DROP TABLE IF EXISTS media_play_sessions;
             ALTER TABLE blueprints DROP COLUMN origin;
             DROP INDEX IF EXISTS idx_reading_sessions_file_ended;
             DROP TABLE IF EXISTS reading_sessions;
             DROP TABLE IF EXISTS work_profiles;
             DROP TABLE IF EXISTS file_mark_dismissed;
             DROP INDEX IF EXISTS idx_file_favorites_created_at;
             DROP TABLE IF EXISTS file_favorites;
             PRAGMA user_version = 17;",
        )
        .expect("退化为 v17 形态失败");
    }

    let mut db = RepoDb::open(&path).expect("重开并升级失败");
    assert_eq!(
        db.schema_version().expect("读版本失败"),
        24,
        "迁移应把权威版本升到 24"
    );

    // 旧行（v17 时代登记的程序）升级后范围必须是 `none`（= 不索引内部）。
    let source_dir = path.parent().expect("临时目录").join("upgrade-media");
    std::fs::create_dir_all(&source_dir).expect("创建源目录失败");
    let source = db
        .mount_source("r-upgrade", source_dir.to_str().unwrap(), None, None)
        .expect("挂载源失败");
    let file_id = "f-upgrade";
    let now = hp_core::time::now_iso();
    db.upsert_file(&hp_core::FileIndexRow {
        id: hp_core::FileId::from_raw(file_id),
        source_id: source.id.clone(),
        relative_path: "Games/Old".to_string(),
        media_type: hp_core::MediaType::Program,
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
    .expect("插入程序行");
    db.register_program(&hp_repo::NewProgram {
        file_id: file_id.to_string(),
        display_name: None,
        exe_relative_path: Some("Game.exe".into()),
        alt_launches_json: None,
        version: None,
        version_source: None,
    })
    .expect("登记程序");

    let row = db
        .get_program(file_id)
        .expect("查程序")
        .expect("程序行必须在");
    assert_eq!(
        row.scan_scope,
        hp_core::ProgramScanScope::None,
        "升级后新增的程序行默认**不索引内部**"
    );

    // 新写入的行必须能正常取回（不是只"列存在"）。
    db.set_program_scan_scope(file_id, hp_core::ProgramScanScope::Media)
        .expect("写内容范围失败");
    let row = db
        .get_program(file_id)
        .expect("查程序")
        .expect("程序行必须在");
    assert_eq!(row.scan_scope, hp_core::ProgramScanScope::Media);

    db.close().expect("关闭失败");
}

#[test]
fn settings_upsert() {
    let g = GlobalDb::open(temp_global_path("settings")).expect("打开全局库失败");
    g.set_setting("lang", "zh").expect("写失败");
    g.set_setting("lang", "en").expect("覆盖失败");
    assert_eq!(
        g.get_setting("lang").expect("读失败").as_deref(),
        Some("en")
    );
    assert_eq!(g.get_setting("missing").expect("读失败"), None);
}

#[test]
fn peek_setting_readonly_behaviour() {
    let missing_path = temp_global_path("peek-missing");
    assert_eq!(
        GlobalDb::peek_setting_readonly(&missing_path, "ui.gpuPreference"),
        None
    );

    let path = temp_global_path("peek-existing");
    let g = GlobalDb::open(&path).expect("打开全局库失败");
    g.set_setting("ui.gpuPreference", "low_power")
        .expect("写入失败");
    drop(g);

    assert_eq!(
        GlobalDb::peek_setting_readonly(&path, "ui.gpuPreference").as_deref(),
        Some("low_power")
    );
    assert_eq!(GlobalDb::peek_setting_readonly(&path, "ui.missing"), None);
}

#[test]
fn get_repo_by_id() {
    let global_path = temp_global_path("get");
    let repo_path = temp_repo_path("g");
    RepoDb::create(&repo_path, "仓库")
        .expect("创建失败")
        .close()
        .expect("关闭失败");

    let id = {
        let mut g = GlobalDb::open(&global_path).expect("打开全局库失败");
        g.register_repo("仓库", repo_path.to_str().unwrap())
            .expect("注册失败")
            .id
    };

    let g = GlobalDb::open(&global_path).expect("重开全局库失败");
    let row = g.get_repo(&id).expect("查询失败").expect("应存在");
    assert_eq!(row.name, "仓库");
    assert_eq!(row.repo_db_path, repo_path.to_str().unwrap());
    assert!(g.get_repo("不存在").expect("查询失败").is_none());
}
