//! `source.programRoots`（D272 / 规划 §15.12 裁决 1 的连带项）。
//!
//! ## 它回答的唯一问题
//!
//! "**哪些目录是已登记的程序根**"——跨源一次性给出全集。
//!
//! 角标的三态（`root` 实心 / `inner` 半透明 / `none` 不画）需要区分"我**是**根"与
//! "我在某个根**之下**"。后者后端已经在给（`source.tree` 的 `is_program`，判据是
//! `is_under_any_prefix`），但前者**只有这份清单能回答**。
//!
//! ## 为什么不给 `SourceTreeNode` 加 `is_program_root`
//!
//! 规划的方案 (a) 本来想加那个字段，裁决时改成了这条命令。理由（§15.12 的原文）：
//! **媒体预览的目录视图拿不到 `source.tree` 的节点**，它只有 `dirPath` + 前缀。若判据
//! 只长在 `source.tree` 上，两个面板就要各写一份"这是不是根"——**两处真值必然漂移**
//! （`sourceMenu.ts` 的头注释已写死这条纪律）。改用一条命令同时喂两个面板，判据只有一处。
//!
//! ## 纯读、不落库、跨源聚合
//!
//! 数据源是 `program_root_entries`（`files` 里 `media_type = 'program'` 且
//! `missing_status = 0` 的行），**一次把所有已登记的源都取一遍**。
//! 量级 = 已登记程序数（`F:\YX` 实测 90+），一次取全没有成本问题；
//! 反过来若按源分 N 次调用，源面板与媒体预览会各发一次，多出来的往返纯属浪费。
//!
//! **为什么不落库**：这是索引的**派生视图**，落库就多一份要维护的副本，
//! 而"登记了但角标里没有"这种不一致没有任何收益（与 `program.list` 不缓存的理由同源）。

use crate::AppState;
use crate::commands::shared::{ApiResponse, api_from_hp, with_repo};
use serde::Serialize;
use tauri::State;

/// 一个已登记的程序根（角标判据的**唯一**数据形状）。
///
/// 三个字段缺一不可，各自对应一个消费点：
/// - `sourceId`：相对路径**只在源内唯一**（`SLG/多娜多娜` 在两个源里是两条不同的事实），
///   前端必须按源过滤，否则另一个源的同名目录会凭空长出角标；
/// - `relativePath`：与 `files.relative_path` **同口径**（`/` 分隔、相对源根），
///   前端拿它做**相等**比对（"我是不是根"）与**前缀**比对（"我在谁的下面"）；
/// - `fileId`：程序行的 `files.id`——「在程序预览里定位」与「取消登记」都要它。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramRootItem {
    pub source_id: String,
    pub relative_path: String,
    pub file_id: String,
}

/// `source.programRoots` 的应答。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramRootsOutcome {
    /// 全仓库已登记的程序根（跨源）。
    ///
    /// **空数组是合法结果**（一个程序都没登记），不是错误——前端因此把"没有角标"
    /// 与"取数失败"分开处理（后者走 `ok: false`）。
    pub roots: Vec<ProgramRootItem>,
}

/// `source.programRoots`：全仓库已登记的程序根（**纯读，不落库**）。
///
/// 归在 `source.*` 域而不是 `program.*`：它的**消费方**是「源」面板与媒体预览目录视图
/// （都在回答关于"目录"的问题），而 `program.*` 是程序实体自己的域（登记 / 启动 / 统计）。
/// 命令名按消费方归域，与 `source.tree` 给 `is_program` 同一条理由。
#[tauri::command]
pub(crate) fn source_program_roots(
    repo_id: String,
    state: State<AppState>,
) -> ApiResponse<ProgramRootsOutcome> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let sources = db.list_sources(&repo_id)?;
        let mut roots = Vec::new();
        for source in sources {
            // 离线源也照列：角标说的是"这个目录**被登记**为程序了"（一条索引事实），
            // 与"源此刻挂没挂上"是两件事——离线时目录树本来就不显示，
            // 这里再过滤一遍只会让"拔了盘再插回来角标消失"变成新的怪现象。
            let entries = db.program_root_entries(source.id.as_str())?;
            for (relative_path, file_id) in entries {
                roots.push(ProgramRootItem {
                    source_id: source.id.as_str().to_string(),
                    relative_path,
                    file_id,
                });
            }
        }
        Ok(ProgramRootsOutcome { roots })
    });
    api_from_hp(outcome)
}

// ============================== 用例 ==============================

#[cfg(test)]
mod tests {
    use hp_core::{AddedBy, AlbumKind, FileId, FileIndexRow, MediaType, ThumbStatus, VerifyStatus};
    use hp_repo::RepoDb;

    /// 建一个仓库 + 两个源，各登记若干程序，返回 `(db, 期望的根清单)`。
    fn seed() -> (RepoDb, Vec<(String, String, String)>) {
        let tmp = tempfile::tempdir().expect("临时目录");
        let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "角标仓库").expect("建库");
        let s1 = db
            .mount_source("repo-1", "C:/yx", None, None)
            .expect("挂源 1");
        let s2 = db
            .mount_source("repo-1", "D:/other", None, None)
            .expect("挂源 2");

        let mut expected = Vec::new();
        for (source, rel) in [
            (&s1, "SLG/多娜多娜"),
            (&s1, "RPG/苍魔锻造"),
            (&s2, "Games/Alice"),
        ] {
            let id = FileId::generate();
            db.upsert_file(&FileIndexRow {
                id: id.clone(),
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
                mtime: "1".to_string(),
                width: None,
                height: None,
                scan_time: "t".to_string(),
                verify_status: VerifyStatus::Ok,
                thumb_status: ThumbStatus::NotGenerated,
                missing_status: 0,
                media_info_json: None,
            })
            .expect("写程序行");
            expected.push((
                source.id.as_str().to_string(),
                rel.to_string(),
                id.as_str().to_string(),
            ));
        }
        // 一个**普通**图片行：它不该出现在程序根清单里（否则每个含图的目录都会长角标）。
        db.upsert_file(&FileIndexRow {
            id: FileId::generate(),
            source_id: s1.id.clone(),
            relative_path: "SLG/多娜多娜/cover.png".to_string(),
            media_type: MediaType::Image,
            marks: Vec::new(),
            content_hash: Some("h".to_string()),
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
        })
        .expect("写图片行");

        expected.sort();
        (db, expected)
    }

    /// 跨源聚合：**两个源的程序根都回来**，且只含程序行。
    ///
    /// 这是本命令区别于 `program_root_entries(单个源)` 的唯一价值——源面板与媒体预览
    /// 目录视图只需要一次调用就能拿到全仓库的判据。
    #[test]
    fn roots_aggregate_across_sources_and_only_program_rows() {
        let (db, mut expected) = seed();
        let mut got: Vec<(String, String, String)> = Vec::new();
        for source in db.list_sources("repo-1").expect("列源") {
            for (rel, file_id) in db.program_root_entries(source.id.as_str()).expect("取根") {
                got.push((source.id.as_str().to_string(), rel, file_id));
            }
        }
        got.sort();
        expected.sort();
        assert_eq!(got, expected, "程序根清单必须跨源聚合且只含程序行");
        // 反向：图片行不在清单里（否则每个含图的目录都会长角标）。
        assert!(
            !got.iter().any(|(_, rel, _)| rel.ends_with(".png")),
            "普通文件不得出现在程序根清单里"
        );
        assert_eq!(got.len(), 3, "两个源合计 3 个程序根");
        assert!(
            got.iter().any(|(sid, _, _)| sid != &got[0].0),
            "清单必须跨源——只有单源就说明聚合没生效"
        );
    }

    /// **缺失的程序行不出现在清单里**（`missing_status = 0` 的过滤）。
    ///
    /// 少了这条，一个已经被删掉的目录仍会带角标，而用户点进去什么都没有。
    #[test]
    fn missing_program_rows_are_excluded() {
        let (mut db, expected) = seed();
        let (_, _, victim) = expected.first().expect("至少一个根").clone();
        db.set_file_missing(&victim, 1).expect("置缺失位");

        let mut got: Vec<String> = Vec::new();
        for source in db.list_sources("repo-1").expect("列源") {
            for (rel, _) in db.program_root_entries(source.id.as_str()).expect("取根") {
                got.push(rel);
            }
        }
        assert_eq!(
            got.len(),
            expected.len() - 1,
            "缺失的程序行不得出现在根清单里"
        );
    }

    /// 一个程序都没登记 ⇒ **空清单**（不是错误）。
    ///
    /// 前端据此把"没有角标"与"取数失败"分开：前者是 `ok: true` + 空数组。
    #[test]
    fn no_programs_yields_an_empty_list() {
        let tmp = tempfile::tempdir().expect("临时目录");
        let mut db = RepoDb::create(tmp.path().join("repo.sqlite3"), "空仓库").expect("建库");
        db.mount_source("repo-1", "C:/empty", None, None)
            .expect("挂源");
        db.create_album("repo-1", "相册", AlbumKind::Fixed, None, None)
            .expect("建相册");

        let mut count = 0;
        for source in db.list_sources("repo-1").expect("列源") {
            count += db
                .program_root_entries(source.id.as_str())
                .expect("取根")
                .len();
        }
        assert_eq!(count, 0, "没登记程序时清单必须为空（合法结果，不是错误）");
        // `AddedBy` 在这里只是让 import 有用（相册成员在本用例里不参与判据）。
        let _ = AddedBy::User;
    }
}
