//! 缺陷 0018（P0-2）回归：相册成员**分页**查询。
//!
//! 背景：`list_album_members` 没有上限，5 万成员的相册会一次性读进内存，
//! 前端还会为每个成员建一个 `IntersectionObserver`（`mediaPreviewCell.tsx`）。
//! 本文件断言新的键集游标分页在**不重不漏**、过滤语义、游标健壮性上成立。

use hp_core::{
    AddedBy, AlbumKind, AlbumMediaType, FileId, FileIndexRow, MediaType, SourceId, ThumbStatus,
    VerifyStatus,
};
use hp_repo::{AlbumMemberCursor, RepoDb};

fn temp_path(tag: &str) -> std::path::PathBuf {
    tempfile::tempdir()
        .expect("创建临时目录失败")
        .keep()
        .join(format!("{tag}.sqlite3"))
}

fn seed_file(db: &mut RepoDb, source_id: &SourceId, rel: &str, media: MediaType) -> FileId {
    let id = FileId::generate();
    let row = FileIndexRow {
        id: id.clone(),
        source_id: source_id.clone(),
        relative_path: rel.to_string(),
        media_type: media,
        marks: Vec::new(),
        content_hash: Some(format!("hash-{rel}")),
        content_hash_algo: Some("BLAKE3".to_string()),
        content_hash_algo_version: Some(1),
        perceptual_hash: None,
        perceptual_hash_algo: None,
        perceptual_hash_algo_version: None,
        size: 1,
        mtime: "1".to_string(),
        width: None,
        height: None,
        scan_time: "t".to_string(),
        verify_status: VerifyStatus::Ok,
        thumb_status: ThumbStatus::NotGenerated,
        missing_status: 0,
        media_info_json: None,
    };
    db.upsert_file(&row).expect("写入文件索引失败");
    id
}

/// 建一个含 `count` 张图片的相册，返回 (repo 相册 id, 全部 file id 顺序)。
fn seed_album(db: &mut RepoDb, count: usize) -> (String, Vec<String>) {
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");
    let album = db
        .create_album(
            "repo-1",
            "大相册",
            AlbumKind::Fixed,
            Some(AlbumMediaType::Multimedia),
            None,
        )
        .expect("创建相册失败");
    let mut ids = Vec::new();
    for i in 0..count {
        let f = seed_file(db, &s.id, &format!("p{i:04}.jpg"), MediaType::Image);
        db.add_album_member(album.id.as_str(), f.as_str(), AddedBy::User, false)
            .expect("加成员失败");
        ids.push(f.as_str().to_string());
    }
    (album.id.as_str().to_string(), ids)
}

/// **核心不变量**：翻完所有页得到的集合，与一次性全量列出**完全相同**（不重不漏）。
#[test]
fn paging_covers_every_member_exactly_once() {
    let path = temp_path("album_page_all");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let (album_id, all_ids) = seed_album(&mut db, 250);

    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<AlbumMemberCursor> = None;
    let mut pages = 0;
    loop {
        let (rows, next) = db
            .query_album_members_page(&album_id, true, true, true, true, true, cursor.as_ref(), 40)
            .expect("分页查询失败");
        assert!(rows.len() <= 40, "单页不得超过请求的 limit");
        seen.extend(rows.iter().map(|r| r.id.as_str().to_string()));
        pages += 1;
        match next {
            Some(c) => cursor = Some(c),
            None => break,
        }
        assert!(pages < 100, "翻页次数异常，可能有环");
    }

    assert_eq!(
        pages, 7,
        "250 项按 40/页应当是 7 页（6 满页 + 1 个 10 项尾页）"
    );
    assert_eq!(seen.len(), 250, "翻页总数必须等于成员总数");
    let mut uniq = seen.clone();
    uniq.sort();
    uniq.dedup();
    assert_eq!(uniq.len(), 250, "不得有重复项");
    let mut expect = all_ids.clone();
    expect.sort();
    assert_eq!(uniq, expect, "翻页得到的集合必须与全量列出完全一致");

    db.close().expect("关闭失败");
}

/// 排序键是 `(added_at, file_id)`：`added_at` 同值（同一批加入）时，
/// 必须靠 `file_id` 决出全序，否则翻页会漏项或重复。
#[test]
fn paging_is_stable_when_added_at_is_identical() {
    let path = temp_path("album_page_ties");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    // 这批成员是在同一秒内加进去的，`added_at` 极可能同值。
    let (album_id, _) = seed_album(&mut db, 120);

    let mut seen: Vec<String> = Vec::new();
    let mut cursor: Option<AlbumMemberCursor> = None;
    loop {
        let (rows, next) = db
            .query_album_members_page(&album_id, true, true, true, true, true, cursor.as_ref(), 7)
            .expect("分页查询失败");
        seen.extend(rows.iter().map(|r| r.id.as_str().to_string()));
        match next {
            Some(c) => cursor = Some(c),
            None => break,
        }
    }
    let mut uniq = seen.clone();
    uniq.sort();
    uniq.dedup();
    assert_eq!(seen.len(), 120, "同值 added_at 下也必须不重不漏");
    assert_eq!(uniq.len(), 120, "不得有重复项");

    db.close().expect("关闭失败");
}

/// 媒体属性过滤下推到 SQL 后语义不变：只返回属性包含的类型。
#[test]
fn media_type_filter_is_applied_in_sql() {
    let path = temp_path("album_page_filter");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");
    let album = db
        .create_album(
            "repo-1",
            "混合",
            AlbumKind::Fixed,
            Some(AlbumMediaType::Multimedia),
            None,
        )
        .expect("创建相册失败");
    for (i, media) in [MediaType::Image, MediaType::Video, MediaType::Audio]
        .iter()
        .enumerate()
    {
        let f = seed_file(&mut db, &s.id, &format!("m{i}.bin"), *media);
        db.add_album_member(album.id.as_str(), f.as_str(), AddedBy::User, false)
            .expect("加成员失败");
    }

    let (all, _) = db
        .query_album_members_page(album.id.as_str(), true, true, true, true, true, None, 50)
        .expect("查询失败");
    assert_eq!(all.len(), 3, "multimedia 应当三种都返回");

    let (images, _) = db
        .query_album_members_page(album.id.as_str(), true, false, false, true, true, None, 50)
        .expect("查询失败");
    assert_eq!(images.len(), 1, "只要图片时应当只返回 1 条");
    assert_eq!(images[0].media_type, MediaType::Image);

    let (videos, _) = db
        .query_album_members_page(album.id.as_str(), false, true, false, true, true, None, 50)
        .expect("查询失败");
    assert_eq!(videos.len(), 1);
    assert_eq!(videos[0].media_type, MediaType::Video);

    db.close().expect("关闭失败");
}

/// 离线媒体源的文件不得出现在相册里（与 `hp-album::visible_members` 同口径）。
#[test]
fn offline_source_members_are_excluded() {
    let path = temp_path("album_page_offline");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");
    let album = db
        .create_album("repo-1", "相册", AlbumKind::Fixed, None, None)
        .expect("创建相册失败");
    let f = seed_file(&mut db, &s.id, "a.jpg", MediaType::Image);
    db.add_album_member(album.id.as_str(), f.as_str(), AddedBy::User, false)
        .expect("加成员失败");

    let (before, _) = db
        .query_album_members_page(album.id.as_str(), true, true, true, true, true, None, 50)
        .expect("查询失败");
    assert_eq!(before.len(), 1, "在线源的文件应当可见");

    // 卸载（标记离线）后不再可见。
    db.unmount_source(s.id.as_str()).expect("标记离线失败");
    let (after, _) = db
        .query_album_members_page(album.id.as_str(), true, true, true, true, true, None, 50)
        .expect("查询失败");
    assert!(after.is_empty(), "离线源的文件不得展示");

    db.close().expect("关闭失败");
}

/// D244 / 缺陷 0051：父相册的成员 = 整棵**子树**里各相册的成员之并（按文件去重）。
///
/// 用户报「拖拽相册 a 变为相册 b 的子相册时，相册 b 的计数未更改」：拖拽只改
/// `parent_album_id`、不动 `album_member`，所以只要查询仍按单相册取数，父相册就永远是
/// 空的。这里钉住的是"改父子关系之后父相册立刻看得到成员"，以及两处口径（分页与计数）
/// 逐项一致。
#[test]
fn subtree_members_include_child_albums_and_dedupe() {
    let path = temp_path("album_page_subtree");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");
    let parent = db
        .create_album("repo-1", "父", AlbumKind::Fixed, None, None)
        .expect("创建相册失败");
    let child = db
        .create_album(
            "repo-1",
            "子",
            AlbumKind::Fixed,
            None,
            Some(parent.id.as_str()),
        )
        .expect("创建子相册失败");

    // 两个文件各在一处，第三个**同时**属于父子两个相册（去重的判据）。
    let a = seed_file(&mut db, &s.id, "a.jpg", MediaType::Image);
    let b = seed_file(&mut db, &s.id, "b.jpg", MediaType::Image);
    let shared = seed_file(&mut db, &s.id, "c.jpg", MediaType::Image);
    for f in [&a, &shared] {
        db.add_album_member(parent.id.as_str(), f.as_str(), AddedBy::User, false)
            .expect("加成员失败");
    }
    for f in [&b, &shared] {
        db.add_album_member(child.id.as_str(), f.as_str(), AddedBy::User, false)
            .expect("加成员失败");
    }

    // 子树聚合：父相册看到 3 个（a / b / shared），子相册只看到它自己的 2 个。
    let (parent_rows, _) = db
        .query_album_members_page(parent.id.as_str(), true, true, true, true, true, None, 50)
        .expect("查询失败");
    let mut parent_ids: Vec<String> = parent_rows
        .iter()
        .map(|r| r.id.as_str().to_string())
        .collect();
    parent_ids.sort();
    let mut expect = vec![
        a.as_str().to_string(),
        b.as_str().to_string(),
        shared.as_str().to_string(),
    ];
    expect.sort();
    assert_eq!(
        parent_ids, expect,
        "父相册必须列出子相册的成员，且 shared 只出现一次"
    );
    assert_eq!(
        db.count_visible_album_members(parent.id.as_str(), true, true, true, true, true)
            .expect("统计失败"),
        3,
        "计数必须与分页同口径（子树聚合、按文件去重）"
    );

    let (child_rows, _) = db
        .query_album_members_page(child.id.as_str(), true, true, true, true, true, None, 50)
        .expect("查询失败");
    assert_eq!(child_rows.len(), 2, "子相册不反向包含父相册的成员");
    assert_eq!(
        db.count_visible_album_members(child.id.as_str(), true, true, true, true, true)
            .expect("统计失败"),
        2,
    );

    db.close().expect("关闭失败");
}

/// D244：把已有的相册**拖进**另一个相册之后，父相册立即看到它的成员（用户报的正是这一步）。
#[test]
fn moving_album_under_parent_updates_parent_membership() {
    let path = temp_path("album_page_move");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");
    let target = db
        .create_album("repo-1", "目标", AlbumKind::Fixed, None, None)
        .expect("创建相册失败");
    let moving = db
        .create_album("repo-1", "被拖的", AlbumKind::Fixed, None, None)
        .expect("创建相册失败");
    let f = seed_file(&mut db, &s.id, "x.jpg", MediaType::Image);
    db.add_album_member(moving.id.as_str(), f.as_str(), AddedBy::User, false)
        .expect("加成员失败");

    assert_eq!(
        db.count_visible_album_members(target.id.as_str(), true, true, true, true, true)
            .expect("统计失败"),
        0,
        "成为子相册之前，目标相册看不到它的成员"
    );

    // 等价于把 `moving` 拖到 `target` 上（`album.move` 只改父级，不动成员行）。
    db.update_album_parent(moving.id.as_str(), Some(target.id.as_str()))
        .expect("改父级失败");
    assert_eq!(
        db.count_visible_album_members(target.id.as_str(), true, true, true, true, true)
            .expect("统计失败"),
        1,
        "成为子相册之后，目标相册的计数必须立刻包含它的成员"
    );
    let (rows, _) = db
        .query_album_members_page(target.id.as_str(), true, true, true, true, true, None, 50)
        .expect("查询失败");
    assert_eq!(rows.len(), 1);

    db.close().expect("关闭失败");
}

/// D246：分页带**归属相册 id**——父相册的列表里能分清"自己的"与"来自子相册的"。
///
/// 界面靠这一列把 `age fx` 自己的图与 `mrito`/`鬼针草` 的图分开：两者**平行**，不是嵌套。
#[test]
fn member_page_carries_owner_album_id() {
    let path = temp_path("album_page_owner");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");
    let parent = db
        .create_album("repo-1", "age fx", AlbumKind::Fixed, None, None)
        .expect("创建相册失败");
    let child = db
        .create_album(
            "repo-1",
            "mrito",
            AlbumKind::Fixed,
            None,
            Some(parent.id.as_str()),
        )
        .expect("创建子相册失败");
    let own = seed_file(&mut db, &s.id, "age fx/a.jpg", MediaType::Image);
    let nested = seed_file(&mut db, &s.id, "mrito/b.jpg", MediaType::Image);
    db.add_album_member(parent.id.as_str(), own.as_str(), AddedBy::User, false)
        .expect("加成员失败");
    db.add_album_member(child.id.as_str(), nested.as_str(), AddedBy::User, false)
        .expect("加成员失败");

    let (rows, _) = db
        .query_album_members_page_with_owner(
            parent.id.as_str(),
            true,
            true,
            true,
            true,
            true,
            None,
            50,
            true,
        )
        .expect("查询失败");
    let mut owners: Vec<(String, String)> = rows
        .into_iter()
        .map(|(f, owner)| (f.relative_path, owner))
        .collect();
    owners.sort();
    assert_eq!(
        owners,
        vec![
            ("age fx/a.jpg".to_string(), parent.id.as_str().to_string()),
            ("mrito/b.jpg".to_string(), child.id.as_str().to_string()),
        ],
        "子树成员必须带出它真正所属的相册（界面据此把两拨文件分开）"
    );

    // `nested = false` 只取相册**自身**的成员。
    let (own_rows, _) = db
        .query_album_members_page_with_owner(
            parent.id.as_str(),
            true,
            true,
            true,
            true,
            true,
            None,
            50,
            false,
        )
        .expect("查询失败");
    assert_eq!(own_rows.len(), 1, "只看本层时子相册的成员不得出现");
    assert_eq!(own_rows[0].0.relative_path, "age fx/a.jpg");

    db.close().expect("关闭失败");
}

/// 游标编解码往返一致；非法游标报错而**不静默从头开始**。
#[test]
fn cursor_roundtrip_and_rejects_garbage() {
    let c = AlbumMemberCursor {
        added_at: "2026-01-02T03:04:05Z".to_string(),
        file_id: "abc-123".to_string(),
    };
    let raw = c.encode();
    assert_eq!(AlbumMemberCursor::decode(&raw).expect("往返应成功"), c);

    // 路径/值里出现分隔符也不能歧义（编码先写长度）。
    let tricky = AlbumMemberCursor {
        added_at: "2026-01-02T03:04:05Z".to_string(),
        file_id: "we\u{1f}ird".to_string(),
    };
    assert_eq!(
        AlbumMemberCursor::decode(&tricky.encode()).expect("含分隔符的值也应往返"),
        tricky
    );

    for bad in ["", "no-separator", "abc", "\u{1f}x", "9999\u{1f}short"] {
        assert!(
            AlbumMemberCursor::decode(bad).is_err(),
            "非法游标 {bad:?} 必须报错，不得静默从头开始"
        );
    }
}

/// 超过上限的 `limit` 被夹到 `ALBUM_MEMBERS_MAX_LIMIT`，不会一次吐出整本相册。
#[test]
fn limit_is_clamped_to_the_maximum() {
    let path = temp_path("album_page_clamp");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let (album_id, _) = seed_album(&mut db, 30);

    let (rows, _) = db
        .query_album_members_page(&album_id, true, true, true, true, true, None, i64::MAX)
        .expect("查询失败");
    assert_eq!(rows.len(), 30, "夹紧后仍应返回全部（30 < 上限）");

    let (rows_small, _) = db
        .query_album_members_page(&album_id, true, true, true, true, true, None, 0)
        .expect("查询失败");
    assert_eq!(rows_small.len(), 1, "limit=0 应夹到 1，而不是返回空或全部");

    db.close().expect("关闭失败");
}

/// 空相册返回空页且无游标。
#[test]
fn empty_album_yields_empty_page() {
    let path = temp_path("album_page_empty");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let album = db
        .create_album("repo-1", "空", AlbumKind::Fixed, None, None)
        .expect("创建相册失败");

    let (rows, next) = db
        .query_album_members_page(album.id.as_str(), true, true, true, true, true, None, 50)
        .expect("查询失败");
    assert!(rows.is_empty());
    assert!(next.is_none());

    db.close().expect("关闭失败");
}

/// 不存在的相册 → `not_found`，而不是空列表（不静默成功）。
#[test]
fn missing_album_is_not_found() {
    let path = temp_path("album_page_missing");
    let db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let err = db
        .query_album_members_page("does-not-exist", true, true, true, true, true, None, 50)
        .expect_err("不存在的相册应当报错");
    assert!(
        matches!(err, hp_core::HpError::NotFound(_)),
        "应当是 NotFound，实际 {err:?}"
    );
    db.close().expect("关闭失败");
}

/// **D-7（D270）回归**：计数必须吃**与分页同一组**媒体属性布尔。
///
/// ## 修的是什么
///
/// 旧签名 `count_visible_album_members(album_id)` 只走子树 CTE、**不按属性过滤**，
/// 而 `query_album_members_page_with_owner` 有五个布尔。于是"属性收得比成员窄"时，
/// 界面行尾的数字比列表条数大——用户看到"这里 3 个"，点进去一个也没有。
///
/// ## 为什么这在真实库里**可达**（不是假想的不变式）
///
/// `set_media_type` 只在**被设置的那个相册**上移除不匹配的成员；而属性会被子相册
/// **继承**（`resolve_media_type` 沿 `parent_album_id` 向上找）。改父相册的属性时，
/// 子相册的成员**没有人清理**——它的有效属性变了，成员行没变。本用例走的正是这条路。
///
/// 阶段 4 的相册角标（`AlbumItem.program_count`）依赖这条：不修的话角标会变成
/// "说有 3 个程序、点进去一个也没有"。
#[test]
fn member_count_takes_the_same_media_type_flags_as_the_page() {
    let path = temp_path("album_page_count_flags");
    let mut db = RepoDb::create(&path, "仓库").expect("创建仓库失败");
    let s = db
        .mount_source("repo-1", "C:/photos", None, None)
        .expect("挂载失败");

    // 两条图片 + 一条程序：属性收窄成「程序」之后只该剩那一条。
    let img_a = seed_file(&mut db, &s.id, "a.jpg", MediaType::Image);
    let img_b = seed_file(&mut db, &s.id, "b.jpg", MediaType::Image);
    let prog = seed_file(&mut db, &s.id, "Games/Alice", MediaType::Program);

    let parent = db
        .create_album(
            "repo-1",
            "父",
            AlbumKind::Fixed,
            Some(AlbumMediaType::Unlimited),
            None,
        )
        .expect("创建相册失败");
    // 子相册不设属性 ⇒ 继承父相册（这正是"继承会让计数与列表分叉"的入口）。
    let child = db
        .create_album(
            "repo-1",
            "子",
            AlbumKind::Fixed,
            None,
            Some(parent.id.as_str()),
        )
        .expect("创建子相册失败");
    for f in [&img_a, &img_b, &prog] {
        db.add_album_member(child.id.as_str(), f.as_str(), AddedBy::User, false)
            .expect("加成员失败");
    }

    // 起点：父相册「无限制」⇒ 三条全可见，计数 = 列表 = 3。
    let (rows, _) = db
        .query_album_members_page(child.id.as_str(), true, true, true, true, true, None, 50)
        .expect("查询失败");
    assert_eq!(rows.len(), 3);
    assert_eq!(
        db.count_visible_album_members(child.id.as_str(), true, true, true, true, true)
            .expect("统计失败"),
        3,
    );

    // 改**父相册**的属性 ⇒ 子相册继承「程序」，而它的成员行**没有被清理**。
    db.update_album_media_type(parent.id.as_str(), Some(AlbumMediaType::Program))
        .expect("改父级属性失败");

    let (rows, _) = db
        .query_album_members_page(
            child.id.as_str(),
            false,
            false,
            false,
            false,
            true,
            None,
            50,
        )
        .expect("查询失败");
    assert_eq!(rows.len(), 1, "继承「程序」之后列表只剩那一条程序行");
    assert_eq!(
        db.count_visible_album_members(child.id.as_str(), false, false, false, false, true)
            .expect("统计失败"),
        1,
        "计数必须与列表同窄；旧的「不过滤属性」口径会写 3（缺陷 D-7 的原始形态）"
    );

    // 反向：把五个布尔**全关**掉时两边都必须是 0——否则"属性一个都不收"的相册
    // 仍会显示一个非零数字（同一个缺陷的另一种表现）。
    let (rows, _) = db
        .query_album_members_page(
            child.id.as_str(),
            false,
            false,
            false,
            false,
            false,
            None,
            50,
        )
        .expect("查询失败");
    assert!(rows.is_empty());
    assert_eq!(
        db.count_visible_album_members(child.id.as_str(), false, false, false, false, false)
            .expect("统计失败"),
        0,
        "五个布尔全关时计数必须是 0（与列表一致）"
    );

    db.close().expect("关闭失败");
}
