//! M3：虚拟相册命令桥接。
//!
//! **D76 迁移状态：已包装**（批次 `album`，2026-09）。全部命令返回
//! `{ ok, data?, error? }`，错误为结构化 `HpError`；前端 `api/album.ts` 经
//! `unwrapApi` 解包，界面按 `code` 走 i18n（D27）。

use hp_album::AlbumService;
use hp_core::{AlbumKind, AlbumMediaType, HpError, HpResult, SyncMode};
use serde::Serialize;
use tauri::State;

use crate::AppState;
use crate::commands::shared::EmitHp;
use crate::commands::shared::{
    AlbumFileItem, ApiAsync, ApiResponse, api_async, api_from_hp, attach_colors, file_to_item,
    with_repo, with_repo_mut,
};

#[derive(Serialize)]
pub(crate) struct AlbumItem {
    id: String,
    repo_id: String,
    parent_album_id: Option<String>,
    name: String,
    kind: String,
    media_type: Option<String>,
    /// 所属同步根相册；同步根指向自己，非镜像相册为 `null`（D128）。
    sync_root_album_id: Option<String>,
    /// 镜像的源内相对目录（`""` = 源根，`null` = 非镜像相册）（D128）。
    sync_dir_path: Option<String>,
    /// 同一父级内的展示顺序，0 起递增（D132）。
    sort_order: i64,
    /// 成员数量：**整棵子树**的可见成员数（自身 + 全部后代相册，按文件去重，D244）。
    ///
    /// 相册树是"父相册 = 一组相册"的容器（D128/D130），用户把相册 a 拖进相册 b 之后，
    /// b 的数字必须立刻把 a 的成员算进来——否则"拖进去"在界面上什么都看不见。
    member_count: i64,
    /// 该相册**子树**里**可见的程序**数量（D272 / 规划 §15.12 裁决 1 的连带项）。
    ///
    /// 相册树节点的**空心**角标用（"本相册子树里**含**已登记的程序"）。
    ///
    /// **不是另起一条计数**：`count_visible_album_members` 已经与列表逐项同口径（D270 / D-7），
    /// 这里只是**只开 `program` 那一档**再数一次——子树 CTE、在线源、缺失位、排除前缀四处
    /// 判据一字不差。`want_program` 取自同一个 `member_flags()`：相册属性**不收**程序时
    /// 它恒 `false` ⇒ 计数为 0 ⇒ 不画角标，于是不会出现"角标说有 3 个程序、点进去一个
    /// 也没有"（那正是 D-7 要消灭的形态）。
    program_count: i64,
    created_at: String,
    updated_at: String,
}

#[derive(Serialize)]
pub(crate) struct AlbumCreateResult {
    album_id: String,
}

#[derive(Serialize)]
pub(crate) struct AlbumMoveResult {
    parent_changed: bool,
    parent_album_id: Option<String>,
    /// 同级顺序是否变化（拖回原位置为 `false`，不写库）（D132）。
    order_changed: bool,
}

#[derive(Serialize)]
pub(crate) struct AlbumUnsyncResult {
    released_children: u64,
}

#[derive(Serialize)]
pub(crate) struct AlbumSetMediaTypeResult {
    removed_count: u64,
    op_record_id: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct AlbumMemberResult {
    added: u64,
}

#[derive(Serialize)]
pub(crate) struct AlbumRemoveResult {
    removed: u64,
}

/// 解析相册媒体属性字符串；缺省或空串表示继承父相册。
fn parse_album_media_type(value: Option<&str>) -> HpResult<Option<AlbumMediaType>> {
    match value {
        None | Some("") => Ok(None),
        Some(s) => AlbumMediaType::from_str(s)
            .map(Some)
            .ok_or_else(|| HpError::InvalidArgument(format!("未知媒体属性: {s}"))),
    }
}

fn album_to_item(a: hp_core::Album, member_count: i64, program_count: i64) -> AlbumItem {
    AlbumItem {
        id: a.id.as_str().to_string(),
        repo_id: a.repo_id.as_str().to_string(),
        parent_album_id: a.parent_album_id.map(|p| p.as_str().to_string()),
        name: a.name,
        kind: a.kind.as_str().to_string(),
        media_type: a.media_type.map(|m| m.as_str().to_string()),
        sync_root_album_id: a.sync_root_album_id.map(|r| r.as_str().to_string()),
        sync_dir_path: a.sync_dir_path,
        sort_order: a.sort_order,
        member_count,
        program_count,
        created_at: a.created_at,
        updated_at: a.updated_at,
    }
}

/// album.create：创建固定型或跟随源型相册。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn album_create(
    repo_id: String,
    name: String,
    kind: String,
    media_type: Option<String>,
    parent_album_id: Option<String>,
    source_id: Option<String>,
    sync_mode: Option<String>,
    include_subsources: Option<bool>,
    filter_json: Option<String>,
    file_ids: Option<Vec<String>>,
    state: State<AppState>,
) -> ApiResponse<AlbumCreateResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        if name.trim().is_empty() {
            return Err(HpError::InvalidArgument("相册名不能为空".into()));
        }
        let kind = AlbumKind::from_str(&kind)
            .ok_or_else(|| HpError::InvalidArgument(format!("未知相册类型: {kind}")))?;
        let media_type = parse_album_media_type(media_type.as_deref())?;

        let album = match kind {
            AlbumKind::Fixed => {
                let files = file_ids.unwrap_or_default();
                AlbumService::create_fixed(
                    db,
                    &repo_id,
                    &name,
                    media_type,
                    parent_album_id.as_deref(),
                    &files,
                )?
            }
            AlbumKind::FollowSource => {
                let source_id = source_id.ok_or_else(|| {
                    HpError::InvalidArgument("跟随源型相册必须提供 sourceId".into())
                })?;
                let mode = SyncMode::from_str(sync_mode.as_deref().unwrap_or("add_only"))
                    .ok_or_else(|| HpError::InvalidArgument("未知同步模式".into()))?;
                AlbumService::create_follow_source(
                    db,
                    &repo_id,
                    &name,
                    media_type,
                    parent_album_id.as_deref(),
                    &source_id,
                    mode,
                    include_subsources.unwrap_or(false),
                    filter_json,
                )?
            }
        };

        Ok(AlbumCreateResult {
            album_id: album.id.as_str().to_string(),
        })
    });
    api_from_hp(outcome)
}

/// album.createSnapshot：「创建为相册（仅当前对象）」——把源/目录当前的对象一次性
/// 复制成**固定型相册**（D128）。
///
/// 快照语义：创建之后不再跟随源；与 `album.createSync` 的区别只在于"是否持续同步"。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn album_create_snapshot(
    repo_id: String,
    name: String,
    media_type: Option<String>,
    parent_album_id: Option<String>,
    source_id: String,
    relative_path: Option<String>,
    include_subsources: Option<bool>,
    state: State<AppState>,
) -> ApiResponse<AlbumCreateResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let name = name.trim();
        if name.is_empty() {
            return Err(HpError::InvalidArgument("相册名不能为空".into()));
        }
        if source_id.trim().is_empty() {
            return Err(HpError::InvalidArgument("创建相册必须提供 sourceId".into()));
        }
        let media_type = parse_album_media_type(media_type.as_deref())?;
        let album = AlbumService::create_snapshot(
            db,
            &repo_id,
            name,
            media_type,
            parent_album_id.as_deref(),
            &source_id,
            relative_path.as_deref(),
            include_subsources.unwrap_or(false),
        )?;
        Ok(AlbumCreateResult {
            album_id: album.id.as_str().to_string(),
        })
    });
    api_from_hp(outcome)
}

/// album.createSync：「创建为同步相册」——建立持续同步的相册，并按源目录层级
/// 自动维护镜像子相册（D128）。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub(crate) fn album_create_sync(
    repo_id: String,
    name: String,
    media_type: Option<String>,
    parent_album_id: Option<String>,
    source_id: String,
    relative_path: Option<String>,
    state: State<AppState>,
) -> ApiResponse<AlbumCreateResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let name = name.trim();
        if name.is_empty() {
            return Err(HpError::InvalidArgument("相册名不能为空".into()));
        }
        if source_id.trim().is_empty() {
            return Err(HpError::InvalidArgument("同步相册必须提供 sourceId".into()));
        }
        let media_type = parse_album_media_type(media_type.as_deref())?;
        let album = AlbumService::create_sync_album(
            db,
            &repo_id,
            name,
            media_type,
            parent_album_id.as_deref(),
            &source_id,
            relative_path.as_deref(),
        )?;
        Ok(AlbumCreateResult {
            album_id: album.id.as_str().to_string(),
        })
    });
    api_from_hp(outcome)
}

/// album.move：把相册移到新的父相册（`parentAlbumId = null` 表示移到顶层）。
///
/// 自包含与互相包含会被拒绝（`validation`），这是父子关系唯一的写入口（D128）。
/// `beforeAlbumId` 指定同级落点（插到该兄弟之前；`null` = 排到同级末尾），
/// 用于拖拽排序（D132）。父级与顺序都未变化时不写库。
#[tauri::command]
pub(crate) fn album_move(
    repo_id: String,
    album_id: String,
    parent_album_id: Option<String>,
    before_album_id: Option<String>,
    state: State<AppState>,
) -> ApiResponse<AlbumMoveResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let outcome = AlbumService::move_album_ordered(
            db,
            &album_id,
            parent_album_id.as_deref(),
            before_album_id.as_deref(),
        )?;
        Ok(AlbumMoveResult {
            parent_changed: outcome.parent_changed,
            parent_album_id: outcome.parent_album_id,
            order_changed: outcome.order_changed,
        })
    });
    api_from_hp(outcome)
}

/// album.unsync：取消同步——同步相册退化为一般（固定型）相册，成员全部保留（D128）。
#[tauri::command]
pub(crate) fn album_unsync(
    repo_id: String,
    album_id: String,
    state: State<AppState>,
) -> ApiResponse<AlbumUnsyncResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let outcome = AlbumService::unsync_album(db, &album_id)?;
        Ok(AlbumUnsyncResult {
            released_children: outcome.released_children,
        })
    });
    api_from_hp(outcome)
}

/// album.setMediaType：修改相册媒体属性（移除不匹配成员并写操作历史）。
#[tauri::command]
pub(crate) fn album_set_media_type(
    repo_id: String,
    album_id: String,
    media_type: Option<String>,
    state: State<AppState>,
) -> ApiResponse<AlbumSetMediaTypeResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let media_type = parse_album_media_type(media_type.as_deref())?;
        let outcome = AlbumService::set_media_type(db, &repo_id, &album_id, media_type)?;
        Ok(AlbumSetMediaTypeResult {
            removed_count: outcome.removed_count,
            op_record_id: outcome.op_record_id,
        })
    });
    api_from_hp(outcome)
}

/// album.addMember：手动加入成员（不匹配相册属性的文件被拒绝）。
#[tauri::command]
pub(crate) fn album_add_member(
    repo_id: String,
    album_id: String,
    file_ids: Vec<String>,
    state: State<AppState>,
) -> ApiResponse<AlbumMemberResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let outcome = AlbumService::add_members(db, &album_id, &file_ids)?;
        Ok(AlbumMemberResult {
            added: outcome.added,
        })
    });
    api_from_hp(outcome)
}

/// album.removeMember：移除成员。
#[tauri::command]
pub(crate) fn album_remove_member(
    repo_id: String,
    album_id: String,
    file_ids: Vec<String>,
    state: State<AppState>,
) -> ApiResponse<AlbumRemoveResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let removed = AlbumService::remove_members(db, &album_id, &file_ids)?;
        Ok(AlbumRemoveResult { removed })
    });
    api_from_hp(outcome)
}

/// album.list：列出仓库下全部相册。
///
/// 每项的 `member_count` 是该相册**子树**的可见成员数（D244）：与 `album.members` 的
/// 分页走同一个递归 CTE（`ALBUM_SUBTREE_CTE`）**与同一组媒体属性布尔**（D270 / D-7），
/// 因此"行尾的数字"与"点进去看到的条数"永不脱节——这正是缺陷 0051 的另一半。
///
/// **为什么计数也要属性布尔**：只走子树 CTE 而不按属性过滤，会让"属性收得比成员窄"的
/// 相册出现"列表 10 条、行尾写 0"。这条在真实库里可达——属性会被子相册**继承**，
/// 而 `set_media_type` 只在设置那一刻清理不匹配成员，继承关系改变时没人重跑那一步。
#[tauri::command]
pub(crate) fn album_list(repo_id: String, state: State<AppState>) -> ApiResponse<Vec<AlbumItem>> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let albums = db.list_albums(&repo_id)?;
        let mut items = Vec::with_capacity(albums.len());
        for a in albums {
            // 计数与分页**取同一组布尔**：`effective_media_type` 解析继承、
            // `member_flags` 展开成五位——两处各写一遍 `match` 正是"列表与计数不一致"
            // 的来源（D113 记过的同形态缺陷），这里与 `album_members` 逐字同源。
            let media_type = AlbumService::effective_media_type(db, a.id.as_str())?;
            let (want_image, want_video, want_audio, want_document, want_program) =
                media_type.member_flags();
            let count = db.count_visible_album_members(
                a.id.as_str(),
                want_image,
                want_video,
                want_audio,
                want_document,
                want_program,
            )?;
            // 程序角标（D272）：**同一个计数函数**、只开 `program` 那一档。
            //
            // 四个布尔全 `false`、只留 `want_program`——于是判据与 `member_count`
            // **逐字同源**（子树 CTE + 在线源 + 缺失位 + 排除前缀），差别只有"收哪一档"。
            // 这正是 D-7 修好之后才敢这么写：计数若仍不过滤属性，角标就会
            // 变成"说有 3 个程序、点进去一个也没有"。
            let program_count =
                db.count_visible_album_members(a.id.as_str(), false, false, false, false, true)?;
            items.push(album_to_item(a, count, program_count));
        }
        Ok(items)
    });
    api_from_hp(outcome)
}

/// `album.members` 的返回体：本页 + 下一页游标（`null` = 已到末页）。
///
/// 与 `file.query` 的 `FileQueryPage` **同形**（D78 先例）：界面按同一套"回传 nextCursor"
/// 的写法消费两种分页，不必记两套规则。同缺陷 0042：游标字段**必须**序列化成驼峰
/// `nextCursor`——否则界面读不到、真机上翻页永远停在第一页（详见 `file.rs` 的说明）。
#[derive(Serialize)]
pub(crate) struct AlbumMembersPage {
    items: Vec<AlbumFileItem>,
    #[serde(rename(serialize = "nextCursor"))]
    next_cursor: Option<String>,
}

/// album.members：**游标分页**列出相册可见成员（按有效媒体属性过滤）。
///
/// **为什么要分页**（`docs/issues/0018`）：旧实现一次性返回全部成员，而
/// `list_album_members` 没有上限——5 万成员的相册会把全部行读进内存，
/// 前端还会为每个成员建一个 `IntersectionObserver`（`mediaPreviewCell.tsx`）。
///
/// - 请求 `{ repoId, albumId, cursor?, limit? }`：`limit` 只是**页大小**（默认 500，上限 1000）；
/// - 响应 `{ items, nextCursor }`：把 `nextCursor` 原样回传即可续页，`null` = 末页；
/// - **排序键**：`(added_at, file_id)` 升序（`added_at` 可能同值，必须带 `file_id` 才是全序）；
/// - 游标是**键集游标**：翻页途中相册增删成员不会漏项/重复；
/// - 媒体属性过滤（D10）与离线源排除与旧实现**语义一致**，只是下推到了 SQL。
#[tauri::command]
pub(crate) fn album_members(
    repo_id: String,
    album_id: String,
    cursor: Option<String>,
    limit: Option<i64>,
    state: State<AppState>,
) -> ApiResponse<AlbumMembersPage> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let parsed_cursor = match cursor.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(raw) => Some(hp_repo::AlbumMemberCursor::decode(raw)?),
        };
        // 有效媒体属性（含嵌套继承）→ 展开成**五个**布尔标志，交给 SQL 过滤。
        //
        // 展开**只有一处实现**（`AlbumMediaType::member_flags`）：这个函数与
        // `AlbumMediaType::contains` 同源，两处各写一遍 `match` 正是"列表与计数不一致"
        // 的来源（D113 记过的同形态缺陷）。属性加档时两边一起变，不会漏。
        let media_type = AlbumService::effective_media_type(db, &album_id)?;
        let (want_image, want_video, want_audio, want_document, want_program) =
            media_type.member_flags();
        // D246：带**归属相册 id** 取数，界面据此把"相册自己的文件"与"来自子相册的文件"
        // 分开（两者平行，不是嵌套）。分页键与上一版完全相同。
        let (rows, next) = db.query_album_members_page_with_owner(
            &album_id,
            want_image,
            want_video,
            want_audio,
            want_document,
            want_program,
            parsed_cursor.as_ref(),
            limit.unwrap_or(500),
            true,
        )?;
        let mut items: Vec<AlbumFileItem> = rows
            .into_iter()
            .map(|(file, owner)| {
                let mut item = file_to_item(file);
                item.album_id = Some(owner);
                item
            })
            .collect();
        attach_colors(db, &mut items)?;
        Ok(AlbumMembersPage {
            items,
            next_cursor: next.map(|c| c.encode()),
        })
    });
    api_from_hp(outcome)
}

/// album.sync：执行跟随源同步，后台运行并发出进度 / 逐文件冲突 / 整体失败事件。
///
/// 异步命令（含 `State<'_, _>` 引用）按 Tauri 的要求返回 `Result`，
/// 由 [`ApiAsync`] 承载——包装仍落在**成功值**里。
///
/// 返回的是 `taskId`：真正的同步在后台线程执行。**三种结果各有其事件**（缺陷 0004）：
/// - 成功 → `album.sync.progress`（计数汇总）；
/// - 成功但存在"本应移除却被 pinned 保留"的成员 → 每个成员一条 `album.sync.conflict`
///   （带**真实 `fileId`** 与原因码 `pinned_kept`），其余成员照常同步；
/// - 整体失败（相册/规则不存在、库错误等）→ `album.sync.failed`。
/// 旧实现把整体失败也发成 `album.sync.conflict` 且 `fileId` 填空串，前端无法定位冲突文件。
#[tauri::command]
pub(crate) async fn album_sync(
    repo_id: String,
    album_id: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> ApiAsync<String> {
    let outcome = (|| -> HpResult<String> {
        if album_id.trim().is_empty() {
            return Err(HpError::InvalidArgument("相册 ID 不能为空".into()));
        }
        let task_id = uuid::Uuid::new_v4().to_string();
        let st = state.inner().clone();
        let app_handle = app.clone();
        let emit_task_id = task_id.clone();
        let emit_album_id = album_id.clone();

        tauri::async_runtime::spawn_blocking(move || {
            match run_album_sync(&st, &repo_id, &album_id) {
                Ok(outcome) => {
                    app_handle.emit_hp(
                        "album.sync.progress",
                        AlbumSyncProgressEvent {
                            task_id: emit_task_id.clone(),
                            album_id: emit_album_id.clone(),
                            added: outcome.added,
                            removed: outcome.removed,
                            pinned: outcome.pinned_kept,
                        },
                    );
                    // 逐文件冲突：一个成员一条事件，fileId 一定非空（缺陷 0004）
                    for conflict in &outcome.conflicts {
                        app_handle.emit_hp(
                            "album.sync.conflict",
                            AlbumSyncConflictEvent {
                                task_id: emit_task_id.clone(),
                                album_id: emit_album_id.clone(),
                                file_id: conflict.file_id.clone(),
                                reason: conflict.reason.clone(),
                            },
                        );
                    }
                }
                Err(e) => {
                    app_handle.emit_hp(
                        "album.sync.failed",
                        AlbumSyncFailedEvent {
                            task_id: emit_task_id.clone(),
                            album_id: emit_album_id.clone(),
                            error: e.to_string(),
                        },
                    );
                }
            }
        });

        Ok(task_id)
    })();
    api_async(api_from_hp(outcome))
}

/// 在后台线程执行相册同步。
fn run_album_sync(
    state: &AppState,
    repo_id: &str,
    album_id: &str,
) -> HpResult<hp_album::SyncOutcome> {
    with_repo_mut(state, repo_id, |db| {
        AlbumService::sync(db, repo_id, album_id)
    })
}

/// album.rename：重命名相册。
#[tauri::command]
pub(crate) fn album_rename(
    repo_id: String,
    album_id: String,
    name: String,
    state: State<AppState>,
) -> ApiResponse<()> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let name = name.trim();
        if name.is_empty() {
            return Err(HpError::InvalidArgument("相册名不能为空".into()));
        }
        db.update_album_name(&album_id, name)
    });
    api_from_hp(outcome)
}

/// album.delete：删除相册（成员关系与同步规则一并清理）。
#[tauri::command]
pub(crate) fn album_delete(
    repo_id: String,
    album_id: String,
    state: State<AppState>,
) -> ApiResponse<()> {
    let outcome = with_repo_mut(&state, &repo_id, |db| db.delete_album(&album_id));
    api_from_hp(outcome)
}

// 事件载荷的权威定义在 `hp-dto`（见 `docs/spec/shared-types.md`）。
use hp_dto::AlbumSyncConflictPayload as AlbumSyncConflictEvent;
use hp_dto::AlbumSyncFailedPayload as AlbumSyncFailedEvent;
use hp_dto::AlbumSyncProgressPayload as AlbumSyncProgressEvent;

#[cfg(test)]
mod wire_shape_tests {
    //! 与 `file.rs` 的 `file_query_page_serializes_cursor_as_camel_case` 同族
    //! （缺陷 0042）：`album.members` 与 `file.query` 是**同形**分页（D78），
    //! 游标必须同为驼峰 `nextCursor`。

    use super::*;

    #[test]
    fn album_members_page_serializes_cursor_as_camel_case() {
        let page = AlbumMembersPage {
            items: vec![],
            next_cursor: Some("cursor-value".into()),
        };
        let json = serde_json::to_value(&page).expect("序列化应成功");
        let obj = json.as_object().expect("返回体应是对象");
        assert!(
            obj.contains_key("nextCursor"),
            "键名必须是 nextCursor，实际 {obj:?}"
        );
        assert!(!obj.contains_key("next_cursor"), "不得再出蛇形键");
    }
}
