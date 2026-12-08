//! 相册属性「文档」/「程序」两档的**列表与计数一致性**（D262 / 规划 §9.1）。
//!
//! 这一族用例防的是"有成员但看不见"这个经典形态（D113 第 379 行记过同一件事）：
//!
//! - `AlbumMediaType::contains`（Rust 领域判据）与
//!   `query_album_members_page` 的**五个 SQL 布尔**是两套实现；
//! - 只改其中一处 → 属性放行、分页列不出（或反过来），
//!   成员行照写、列表永远是空，而**卸载源的影响评估也会多算**。
//!
//! 因此这里不测"某一档收什么"，而是测**两套实现逐项相等**：
//! 对每一种 `AlbumMediaType` × 每一种 `MediaType`，`contains` 的答案必须与
//! "分页能不能列出这个文件"一致。新增一档属性时这条会把两边一起逼齐。

use hp_core::{AlbumMediaType, MediaType, ThumbStatus, VerifyStatus};
use hp_repo::RepoDb;

/// 建一个仓库 + 一个源 + 每个 `MediaType` 一条索引行，并把它们全部加进相册。
fn setup(tmp: &tempfile::TempDir) -> (RepoDb, String, Vec<(MediaType, String)>) {
    let source_dir = tmp.path().join("media");
    std::fs::create_dir_all(&source_dir).expect("创建源目录");
    let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "相册仓库").expect("创建仓库");
    let source = db
        .mount_source("test-repo", source_dir.to_str().unwrap(), None, None)
        .expect("挂载源");

    // 五种媒体类型各一条行。注意**程序行的相对路径指向"目录"**这一点在本用例里
    // 不重要（我们只测属性过滤的判据，不碰磁盘），但保持形态一致便于阅读。
    let samples = [
        (MediaType::Image, "a.png"),
        (MediaType::Video, "b.mp4"),
        (MediaType::Audio, "c.mp3"),
        (MediaType::Text, "d.txt"),
        (MediaType::Pdf, "e.pdf"),
        (MediaType::Program, "Games/Alice"),
    ];
    let now = hp_core::time::now_iso();
    let mut ids = Vec::new();
    for (mt, rel) in samples {
        let row = hp_core::FileIndexRow {
            id: hp_core::FileId::generate(),
            source_id: source.id.clone(),
            relative_path: rel.to_string(),
            media_type: mt,
            marks: Vec::new(),
            content_hash: None,
            content_hash_algo: None,
            content_hash_algo_version: None,
            perceptual_hash: None,
            perceptual_hash_algo: None,
            perceptual_hash_algo_version: None,
            size: 1,
            mtime: now.clone(),
            width: None,
            height: None,
            scan_time: now.clone(),
            verify_status: VerifyStatus::Ok,
            thumb_status: ThumbStatus::NotGenerated,
            missing_status: 0,
            media_info_json: None,
        };
        db.upsert_file(&row).expect("写索引行");
        ids.push((mt, row.id.as_str().to_string()));
    }
    (db, source.id.as_str().to_string(), ids)
}

/// 用某个属性建相册并把全部行加进去。
fn album_with(db: &mut RepoDb, media_type: AlbumMediaType, ids: &[(MediaType, String)]) -> String {
    let album = db
        .create_album(
            "test-repo",
            &format!("相册-{}", media_type.as_str()),
            hp_core::AlbumKind::Fixed,
            Some(media_type),
            None,
        )
        .expect("建相册");
    for (_, id) in ids {
        db.add_album_member(album.id.as_str(), id, hp_core::AddedBy::User, false)
            .expect("加成员");
    }
    album.id.as_str().to_string()
}

/// 所有相册属性（新增档位时**必须**往这里加一行，否则本用例的覆盖面会静默缩小）。
const ALL_ALBUM_MEDIA_TYPES: &[AlbumMediaType] = &[
    AlbumMediaType::Image,
    AlbumMediaType::Video,
    AlbumMediaType::Audio,
    AlbumMediaType::Multimedia,
    AlbumMediaType::Unlimited,
    AlbumMediaType::Document,
    AlbumMediaType::Program,
];

/// 所有文件媒体类型。
const ALL_MEDIA_TYPES: &[MediaType] = &[
    MediaType::Image,
    MediaType::Video,
    MediaType::Audio,
    MediaType::Text,
    MediaType::Pdf,
    MediaType::Program,
];

/// **核心不变式**：`contains()` 与分页 SQL 逐项同口径。
///
/// 对每一种属性：分页列出的文件集合 == `contains()` 说"收"的那些。
#[test]
fn member_page_matches_contains_for_every_album_media_type() {
    let tmp = tempfile::tempdir().expect("临时目录");
    for album_type in ALL_ALBUM_MEDIA_TYPES {
        // 每个属性一个独立的库（避免相册之间互相干扰，也让失败信息更清楚）。
        let dir = tempfile::tempdir_in(tmp.path()).expect("子目录");
        let (mut db, _source_id, ids) = setup(&dir);
        let album_id = album_with(&mut db, *album_type, &ids);
        let (flags_image, flags_video, flags_audio, flags_document, flags_program) =
            album_type.member_flags();
        let (rows, _next) = db
            .query_album_members_page(
                &album_id,
                flags_image,
                flags_video,
                flags_audio,
                flags_document,
                flags_program,
                None,
                100,
            )
            .expect("查成员");

        let listed: Vec<MediaType> = rows.iter().map(|r| r.media_type).collect();
        // `contains()` 的答案集（同一批样例行）。
        let expected: Vec<MediaType> = ids
            .iter()
            .map(|(mt, _)| *mt)
            .filter(|mt| album_type.contains(*mt))
            .collect();

        assert_eq!(
            listed.len(),
            expected.len(),
            "属性 {} 的成员数与 contains() 不一致：分页 {:?} / contains {:?}",
            album_type.as_str(),
            listed,
            expected
        );
        for wanted in &expected {
            assert!(
                listed.contains(wanted),
                "属性 {} 应列出 {:?}（contains 说收），实际只有 {:?}",
                album_type.as_str(),
                wanted,
                listed
            );
        }
        for unwanted in ALL_MEDIA_TYPES
            .iter()
            .filter(|mt| !album_type.contains(**mt))
        {
            assert!(
                !listed.contains(unwanted),
                "属性 {} 不该列出 {:?}（contains 说不收），实际 {:?}",
                album_type.as_str(),
                unwanted,
                listed
            );
        }
    }
}

/// 裁决 5 的三条硬口径（用户原话："「无限制」收程序，「媒体」不收"）。
#[test]
fn unlimited_takes_programs_but_multimedia_does_not() {
    assert!(
        AlbumMediaType::Unlimited.contains(MediaType::Program),
        "unlimited = 字面意义上什么都能放"
    );
    assert!(
        !AlbumMediaType::Multimedia.contains(MediaType::Program),
        "multimedia 的定义就是图像 / 视频 / 音频"
    );
    // 书同一条口径：`unlimited` 收、`multimedia` 不收。
    assert!(AlbumMediaType::Unlimited.contains(MediaType::Text));
    assert!(AlbumMediaType::Unlimited.contains(MediaType::Pdf));
    assert!(!AlbumMediaType::Multimedia.contains(MediaType::Text));
    assert!(!AlbumMediaType::Multimedia.contains(MediaType::Pdf));
}

/// 「文档」= 书（文本类 + PDF），判据**复用 `is_book()`**、不另写一份。
#[test]
fn document_is_exactly_the_book_predicate() {
    for mt in ALL_MEDIA_TYPES {
        assert_eq!(
            AlbumMediaType::Document.contains(*mt),
            mt.is_book(),
            "文档档位的判据必须与 MediaType::is_book() 逐项相等（{mt:?}）"
        );
    }
}

/// 「程序」只收程序；其余四档（image/video/audio/document）都不收它。
#[test]
fn program_only_goes_into_the_program_bucket() {
    for album_type in ALL_ALBUM_MEDIA_TYPES {
        let takes = album_type.contains(MediaType::Program);
        let expected = matches!(
            album_type,
            AlbumMediaType::Program | AlbumMediaType::Unlimited
        );
        assert_eq!(
            takes,
            expected,
            "属性 {} 对程序行的收集合不符（应为 {expected}）",
            album_type.as_str()
        );
    }
}

/// 五个布尔与 `contains` 同源：`member_flags` 是唯一展开点。
#[test]
fn member_flags_are_derived_from_contains() {
    for album_type in ALL_ALBUM_MEDIA_TYPES {
        let (i, v, a, d, p) = album_type.member_flags();
        assert_eq!(i, album_type.contains(MediaType::Image));
        assert_eq!(v, album_type.contains(MediaType::Video));
        assert_eq!(a, album_type.contains(MediaType::Audio));
        // 文档是"文本类 + PDF"的并集：两者必须同取同舍，否则单取一个会漏掉另一半。
        assert_eq!(d, album_type.contains(MediaType::Text));
        assert_eq!(d, album_type.contains(MediaType::Pdf));
        assert_eq!(p, album_type.contains(MediaType::Program));
    }
}

/// 计数与列表同口径：`count_visible_album_members` 不得比列表多或少。
///
/// **两处刻意不同的口径，本用例把边界说清**：
/// - `count_visible_album_members` 数的是"子树里**可见**的成员行"（在线源 + 未缺失 +
///   未被排除子目录），**不按媒体属性过滤**——它是相册树上的"这个相册有几个对象"，
///   是**存储层事实**；
/// - `album.members`（分页）还要再过一道**媒体属性**过滤。
///
/// 因此在"属性窄于成员集合"时两者**必然**不等，而这不是缺陷：设置属性时会
/// **移除不匹配的成员**（`hp-album` 的 `set_media_type` 路径），所以真实的库里
/// 不会出现"成员比属性多"。本用例诚实地把这个边界写出来，而不是造一个假的不变式。
#[test]
fn member_count_counts_members_regardless_of_media_type() {
    let tmp = tempfile::tempdir().expect("临时目录");
    for album_type in [
        AlbumMediaType::Document,
        AlbumMediaType::Program,
        AlbumMediaType::Multimedia,
    ] {
        let dir = tempfile::tempdir_in(tmp.path()).expect("子目录");
        let (mut db, _source_id, ids) = setup(&dir);
        let album_id = album_with(&mut db, album_type, &ids);
        let (i, v, a, d, p) = album_type.member_flags();
        let (rows, _) = db
            .query_album_members_page(&album_id, i, v, a, d, p, None, 100)
            .expect("查成员");
        // 明细计数：`count_visible_album_members` 是**不加媒体属性过滤**的可见成员数。
        let raw = db.count_visible_album_members(&album_id).expect("计数");
        assert_eq!(
            raw as usize,
            ids.len(),
            "属性 {} 的存储层计数应等于成员行数（它不按媒体属性过滤）",
            album_type.as_str()
        );
        // 列表行数恰好等于 contains() 认下的那几档。
        let expected = ids
            .iter()
            .filter(|(mt, _)| album_type.contains(*mt))
            .count();
        assert_eq!(
            rows.len(),
            expected,
            "属性 {} 的列表行数必须与 contains() 逐项相等（区间 {:?}）",
            album_type.as_str(),
            rows.iter().map(|r| r.media_type).collect::<Vec<_>>()
        );
    }
}

/// **真正要守住的那条一致性**：`set_media_type` 之后（成员已被移除到只剩匹配的），
/// 存储层计数与列表行数**必然相等**——这才是用户看得到的"列表 3 条、行尾写 3"。
#[test]
fn after_applying_the_media_type_count_and_list_agree() {
    let tmp = tempfile::tempdir().expect("临时目录");
    for album_type in [
        AlbumMediaType::Document,
        AlbumMediaType::Program,
        AlbumMediaType::Multimedia,
        AlbumMediaType::Image,
    ] {
        let dir = tempfile::tempdir_in(tmp.path()).expect("子目录");
        let (mut db, _source_id, ids) = setup(&dir);
        let album_id = album_with(&mut db, album_type, &ids);
        // 模拟 `set_media_type` 的"移除不匹配成员"这一步。
        let unwanted: Vec<String> = ids
            .iter()
            .filter(|(mt, _)| !album_type.contains(*mt))
            .map(|(_, id)| id.clone())
            .collect();
        if !unwanted.is_empty() {
            db.remove_album_members(&album_id, &unwanted)
                .expect("移除不匹配的成员");
        }
        let (i, v, a, d, p) = album_type.member_flags();
        let (rows, _) = db
            .query_album_members_page(&album_id, i, v, a, d, p, None, 100)
            .expect("查成员");
        let count = db.count_visible_album_members(&album_id).expect("计数");
        assert_eq!(
            count as usize,
            rows.len(),
            "属性 {} 收敛后计数 {count} 与列表 {} 必须相等（否则就是「有成员但看不见」）",
            album_type.as_str(),
            rows.len()
        );
    }
}

/// 往返：`as_str` / `from_str` 对两档新属性成立（存进库里再读回来不丢）。
#[test]
fn new_album_media_types_round_trip() {
    for t in [AlbumMediaType::Document, AlbumMediaType::Program] {
        assert_eq!(AlbumMediaType::from_str(t.as_str()), Some(t));
    }
    // 旧五档不受影响。
    for t in [
        AlbumMediaType::Image,
        AlbumMediaType::Video,
        AlbumMediaType::Audio,
        AlbumMediaType::Multimedia,
        AlbumMediaType::Unlimited,
    ] {
        assert_eq!(AlbumMediaType::from_str(t.as_str()), Some(t));
    }
    assert_eq!(AlbumMediaType::from_str("flac"), None);
}
