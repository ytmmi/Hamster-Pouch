//! M2：媒体源命令桥接（挂载/卸载/重命名/列表/目录树/扫描/取消）。
//!
//! **D76 迁移状态：已包装**（批次 `source`，2026-09）。全部命令返回
//! `{ ok, data?, error? }`，错误为结构化 `HpError`；前端 `api/source.ts` 经
//! `unwrapApi` 解包，界面按 `code` 走 i18n（D27）。
//! 两个长任务命令（`source.scan` / `source.unmount`）是异步命令，用 `ApiAsync`。

use std::path::Path;
use std::time::{Duration, Instant};

use hp_core::{HpError, HpResult, Source};
use hp_repo::{RepoDb, build_source_tree, retain_visible_paths};
use hp_scanner::{
    ScanOptions, ScanOutcome, ScanPhase, ScanProgress, SourceRootState, classify_source_root,
    purge_excluded_derivatives,
};
use serde::Serialize;
use tauri::State;

use crate::AppState;
use crate::commands::shared::EmitHp;
use crate::commands::shared::{
    ApiAsync, ApiResponse, api_async, api_from_hp, ensure_repo_binding, with_repo, with_repo_mut,
};
use crate::tasks::{RequestOutcome, TaskControl, TaskKind};

/// 扫描时单个外部媒体进程（ffprobe 探测 / ffmpeg 抽帧）的超时上限。
const SCAN_MEDIA_TIMEOUT: Duration = Duration::from_secs(20);

/// 进度事件最小间隔（节流）：大源逐文件上报会把事件通道打满；
/// 但**遍历阶段的首帧与索引阶段的收尾帧必须放行**，否则进度条只到 99% 或干脆不出现。
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(80);

#[derive(Serialize)]
pub(crate) struct SourceItem {
    id: String,
    repo_id: String,
    local_path: String,
    alias: Option<String>,
    parent_source_id: Option<String>,
    mounted: bool,
    mounted_at: String,
}

/// 媒体源目录树节点（源节点含本地路径与源 ID；子文件夹节点两者均为 None）。
#[derive(Serialize)]
pub(crate) struct SourceTreeNode {
    key: String,
    name: String,
    relative_path: Option<String>,
    local_path: Option<String>,
    source_id: Option<String>,
    file_count: i64,
    /// **这个目录在不在**某个已登记程序根之下（D264 / D272 修正 D-5 的注释）。
    ///
    /// ⚠️ **不是**"这个目录自己是不是根"。判据是
    /// [`hp_repo::is_under_any_prefix`] 的**前缀**语义：程序根 `a/b` 命中 `a/b` **自身**
    /// 与 `a/b/...` 的**全部后代**——与扫描器的剪枝判据逐字一致（同一份程序根清单）。
    ///
    /// 原文写的是"这个目录**是不是**已登记的程序根"，与实现不符（缺陷 D-5）：
    /// 按那句注释理解，`demo/犬公主/game_Data` 会被读成"它自己是一个程序根"，
    /// 而它其实只是**在** `demo/犬公主` 之下。要问"我自己是不是根"，用
    /// `source.programRoots` 的 `relativePath` **相等**比对（D272 新增的那条命令）。
    ///
    /// 源面板的右键菜单因此才能**分档**：程序目录给「扫描媒体 / 扫描文档 / 扫描全量 /
    /// 取消登记」，普通目录给「登记为程序 / 排除 …」。**该分档不受上面那条语义差异
    /// 影响**：`sourceMenuKind` 只看 `relativePath === null` 与 `isProgram`，
    /// 两种语义给出同一档菜单。
    ///
    /// **源根恒为 `false`**：源根是源本身，不是某个程序（程序的根一定在源内）。
    is_program: bool,
    /// **拥有**这个目录的那个程序行的 `files.id`。
    ///
    /// 取**最长命中前缀**（`a/b/c` 比 `a/b` 更具体）：程序根自身与它的全部后代拿到
    /// **同一个** id——「取消登记」要取消的是"拥有这个目录的那个程序"，后代节点
    /// 因此也必须带它，否则用户在一个深层目录上右键会看不到「取消登记」。
    ///
    /// 原文写的是"只有程序目录有"，同样与实现不符：后代节点**也**有（缺陷 D-5）。
    ///
    /// 「取消登记」这条命令要的**恰恰是程序行的 id**（`program.unregister` 的入参），
    /// 因此后端在这里一并给出——前端因此**不必**再发一条命令去查 id。
    program_file_id: Option<String>,
    children: Vec<SourceTreeNode>,
}

fn source_to_item(s: Source) -> SourceItem {
    SourceItem {
        id: s.id.as_str().to_string(),
        repo_id: s.repo_id.as_str().to_string(),
        local_path: s.local_path,
        alias: s.alias,
        parent_source_id: s.parent_source_id.map(|p| p.as_str().to_string()),
        mounted: s.mounted,
        mounted_at: s.mounted_at,
    }
}

/// source.mount：挂载媒体源。
#[tauri::command]
pub(crate) fn source_mount(
    repo_id: String,
    local_path: String,
    alias: Option<String>,
    parent_source_id: Option<String>,
    state: State<AppState>,
    app: tauri::AppHandle,
) -> ApiResponse<SourceItem> {
    let mut started: Option<(String, String)> = None;
    let outcome = (|| -> HpResult<SourceItem> {
        if local_path.trim().is_empty() {
            return Err(HpError::InvalidArgument("媒体源路径不能为空".into()));
        }
        with_repo_mut(&state, &repo_id, |db| {
            let source = db.mount_source(
                &repo_id,
                &local_path,
                alias.as_deref(),
                parent_source_id.as_deref(),
            )?;
            started = Some((source.id.as_str().to_string(), source.local_path.clone()));
            Ok(source_to_item(source))
        })
    })();
    // 挂载成功即开始实时监听（失败则什么都不做——没挂上的源不该有线程）。
    if outcome.is_ok()
        && let Some((source_id, path)) = started
        && let Some(repo_path) = crate::commands::shared::current_repo_path(&state)
    {
        crate::source_watch::service().start(&app, &repo_path, &repo_id, &source_id, &path);
    }
    api_from_hp(outcome)
}

/// 卸载前的影响预估：该源牵连哪些相册、将删除多少数据。
///
/// 卸载弹窗必须先拿到这些数字才能如实告知用户"会删掉什么"。
#[derive(Serialize)]
pub(crate) struct UnmountPreviewAlbum {
    album_id: String,
    name: String,
    members: i64,
}

#[derive(Serialize)]
pub(crate) struct UnmountPreview {
    /// 该源的文件索引行数。
    file_count: i64,
    /// 受影响的相册（含各自成员数）。
    albums: Vec<UnmountPreviewAlbum>,
    /// 将被删除的相册成员关系总数。
    member_count: i64,
    /// 将被删除的人工 + 自动 tag 关联数。
    tag_count: i64,
    /// 将被删除的评分数。
    rating_count: i64,
    /// 将被删除的色彩参考数。
    color_count: i64,
    /// 将被删除的 AI 覆盖撤销记录数。
    ai_undo_count: i64,
    /// 因该源被卸载而改为普通相册的跟随相册数。
    sync_album_count: i64,
    /// 被摘挂为顶层源的子源数。
    child_source_count: i64,
}

/// source.unmount.preview：卸载影响预估（只读）。
#[tauri::command]
pub(crate) fn source_unmount_preview(
    repo_id: String,
    source_id: String,
    state: State<AppState>,
) -> ApiResponse<UnmountPreview> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let counts = db.source_data_counts(&source_id)?;
        let albums = db.list_album_source_members(&source_id)?;
        let member_count = albums.iter().map(|a| a.members).sum();
        Ok(UnmountPreview {
            file_count: counts.files as i64,
            albums: albums
                .into_iter()
                .map(|a| UnmountPreviewAlbum {
                    album_id: a.album_id,
                    name: a.album_name,
                    members: a.members,
                })
                .collect(),
            member_count,
            tag_count: counts.tags as i64,
            rating_count: counts.ratings as i64,
            color_count: counts.color_refs as i64,
            ai_undo_count: counts.ai_undo as i64,
            sync_album_count: counts.sync_albums as i64,
            child_source_count: counts.child_sources as i64,
        })
    });
    api_from_hp(outcome)
}

/// source.unmount：**完全卸载**媒体源。
///
/// 删除该源在本仓库的全部数据（文件索引、tag 关联、评分、色彩参考、相册成员、
/// AI 撤销记录、跟随规则/状态、源记录），**磁盘上的真实文件一律不动**（D26）。
/// 子源摘挂为顶层源；跟随该源的相册降级为普通相册。整个过程在**一个事务**里。
///
/// 后台执行，通过 `source.unmount.progress|completed|error` 上报。
#[tauri::command]
pub(crate) async fn source_unmount(
    repo_id: String,
    source_id: String,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> ApiAsync<String> {
    let outcome = (|| -> HpResult<String> {
        if source_id.trim().is_empty() {
            return Err(HpError::InvalidArgument("媒体源 ID 不能为空".into()));
        }
        ensure_repo_binding(&state, &repo_id)?;
        let body_app = app.clone();
        let body_source_id = source_id.clone();
        let event_source_id = source_id.clone();
        crate::commands::task_shell::spawn_repo_task(
            &state,
            &app,
            TaskKind::Unmount,
            crate::commands::task_shell::BUSY_PLAIN,
            move |control, repo_path| run_unmount(&body_app, &control, &body_source_id, &repo_path),
            move |app_handle, task_id, result| {
                let task_id = task_id.to_string();
                match result {
                    Ok(Ok(outcome)) => app_handle.emit_hp(
                        "source.unmount.completed",
                        UnmountCompletedEvent {
                            task_id,
                            source_id: event_source_id.clone(),
                            cancelled: outcome.cancelled,
                            members: outcome.counts.album_members,
                            files: outcome.counts.files,
                            tags: outcome.counts.tags,
                            ratings: outcome.counts.ratings,
                            colors: outcome.counts.color_refs,
                            sync_albums: outcome.counts.sync_albums,
                            child_sources: outcome.counts.child_sources,
                        },
                    ),
                    Ok(Err(e)) => app_handle.emit_hp(
                        "source.unmount.error",
                        UnmountErrorEvent {
                            task_id,
                            source_id: event_source_id.clone(),
                            error: e.to_string(),
                        },
                    ),
                    Err(_) => app_handle.emit_hp(
                        "source.unmount.error",
                        UnmountErrorEvent {
                            task_id,
                            source_id: event_source_id.clone(),
                            error: "卸载线程异常终止".into(),
                        },
                    ),
                }
                // 源已经卸载：监听线程跟着收手（进程内的停止开关只在这里与 repo.close 置位）。
                crate::source_watch::service().stop(&event_source_id);
            },
        )
    })();
    api_async(api_from_hp(outcome))
}

/// 在后台线程执行**完全卸载**（独立连接，不占用主连接锁）。
///
/// `control` 是**本任务自己的**控制块（来自 `TaskRegistry`）：任务 ID 与取消标志都取自它，
/// 不再读取任何全局标志——这正是缺陷 0003 的修复点。
fn run_unmount(
    app: &tauri::AppHandle,
    control: &TaskControl,
    source_id: &str,
    repo_path: &Path,
) -> HpResult<hp_repo::PurgeResult> {
    let mut db = RepoDb::open(repo_path)?;
    db.get_source(source_id)?
        .ok_or_else(|| HpError::NotFound(format!("媒体源不存在: {source_id}")))?;

    let emit_app = app.clone();
    let emit_task_id = control.task_id().to_string();
    let emit_source_id = source_id.to_string();
    let emit_phase = |phase: &str, processed: u64, total: u64| {
        emit_app.emit_hp(
            "source.unmount.progress",
            UnmountProgressEvent {
                task_id: emit_task_id.clone(),
                source_id: emit_source_id.clone(),
                phase: phase.to_string(),
                processed,
                total,
            },
        );
    };

    let should_cancel = || control.is_cancelled();
    db.purge_source_data(source_id, &should_cancel, &mut |phase, processed, total| {
        let name = match phase {
            hp_repo::PurgePhase::Counting => "counting",
            hp_repo::PurgePhase::SyncRules => "syncRules",
            hp_repo::PurgePhase::Children => "children",
            hp_repo::PurgePhase::Derived => "derived",
            hp_repo::PurgePhase::Files => "files",
            hp_repo::PurgePhase::Source => "source",
        };
        emit_phase(name, processed, total);
    })
}

/// task.status：长任务快照（前端浮窗的对账依据）。
///
/// 浮窗只靠终止事件收尾并不可靠：事件若因界面线程繁忙而丢失，
/// 用户就会看到一个永远转圈的"正在卸载"。前端因此定期对账——
/// 若长时间没有进度事件且此处返回 `busy = false`，说明任务早已结束，浮窗自行收起。
///
/// 除 `busy` 外还回报当前任务的 `taskId` / `kind` / `paused`（`task.*` 三条控制命令
/// 都要 `taskId`，浮窗重建后得先问清"当前是哪条任务"；缺陷 0003）。
#[tauri::command]
pub(crate) fn task_status(state: State<AppState>) -> ApiResponse<TaskStatus> {
    let snapshot = state.tasks.snapshot();
    let busy = state.tasks.is_busy();
    let kind = snapshot.as_ref().map(|s| s.kind);
    api_from_hp(Ok(TaskStatus {
        busy,
        task_id: snapshot.map(|s| s.task_id),
        kind: kind.map(|k| k.as_str().to_string()),
        // 只有扫描会被挂起；无任务时不给值（避免报出上一条任务遗留的扫描器状态）。
        paused: match kind {
            Some(TaskKind::Scan) => Some(state.scanner.is_paused()),
            _ => None,
        },
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TaskStatus {
    busy: bool,
    task_id: Option<String>,
    kind: Option<String>,
    paused: Option<bool>,
}

/// source.health：列出各媒体源的**路径三态**（D258）。
///
/// 三态来自 `hp_scanner::classify_source_root`（判据只有一条：**父目录还在不在**）：
/// `available`（在线）/ `deleted`（路径被删除）/ `offline`（盘没插、网没连）。
///
/// **为什么只读不写**：它只回答"这个源现在怎么样"，不改任何一行。用户看到
/// 「路径已失效」之后要不要重新定位，由界面上的「重新定位源路径」显式决定。
///
/// **相册的范围也在这里给**（`suspect_album_source_ids`）：点相册时要知道"这个相册
/// 的成员来自哪些源、其中哪些路径可疑"。成员可能跨源，把这个映射放在同一条命令里，
/// 界面点相册时就**不必再查一次库**——一次 IPC 拿到全部事实。
#[tauri::command]
pub(crate) fn source_health(
    repo_id: String,
    state: State<AppState>,
) -> ApiResponse<SourceHealthResult> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let sources = db.list_mounted_sources(&repo_id)?;
        let mut items = Vec::with_capacity(sources.len());
        let mut invalid_sources = Vec::new();
        for source in sources {
            let root_state = classify_source_root(&source.local_path);
            let file_count = db.count_files_by_source(source.id.as_str())? as u64;
            let path_invalid = root_state == SourceRootState::Deleted;
            if path_invalid {
                invalid_sources.push(source.id.as_str().to_string());
            }
            items.push(SourceHealthItem {
                source_id: source.id.as_str().to_string(),
                root_state: root_state.as_str().to_string(),
                file_count,
                path_invalid,
            });
        }
        // 相册 → 它的成员来自哪些源。**只保留路径可疑的源**：界面点相册时只对
        // 可疑的那些发起扫描（用户口径：跨源相册不惊动健康大源）。
        let mut suspect_album_source_ids: std::collections::BTreeMap<String, Vec<String>> =
            std::collections::BTreeMap::new();
        // 仅在存在路径失效源时才查相册成员源映射，消除健康状态下的 N+1 查询。
        if !invalid_sources.is_empty() {
            for album in db.list_albums(&repo_id)? {
                let mut suspects = Vec::new();
                for source_id in db.list_album_member_source_ids(album.id.as_str())? {
                    if invalid_sources.iter().any(|id| id == &source_id) {
                        suspects.push(source_id);
                    }
                }
                if !suspects.is_empty() {
                    suspect_album_source_ids.insert(album.id.as_str().to_string(), suspects);
                }
            }
        }
        Ok(SourceHealthResult {
            items,
            suspect_album_source_ids,
        })
    });
    api_from_hp(outcome)
}

/// source.relocate：把媒体源指向**新的本地路径**（源目录被删除 / 移走后用）。
///
/// **它不删任何一行**：库里的索引行原样留着，下一轮扫描靠**移动识别**
/// （内容哈希一致 + 旧路径已消失）把行接回原 id，标签 / 评分 / 相册成员因此不丢。
///
/// 路径必须是一个**存在的目录**——指向不存在的目录等于把"路径失效"换个地方再犯一次。
#[tauri::command]
pub(crate) fn source_relocate(
    repo_id: String,
    source_id: String,
    local_path: String,
    state: State<AppState>,
) -> ApiResponse<SourceRelocateResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        if local_path.trim().is_empty() {
            return Err(HpError::InvalidArgument("媒体源路径不能为空".into()));
        }
        let source = db
            .get_source(&source_id)?
            .ok_or_else(|| HpError::NotFound(format!("媒体源不存在: {source_id}")))?;
        if !Path::new(local_path.trim()).is_dir() {
            return Err(HpError::InvalidArgument(format!(
                "新的源路径不是一个目录: {}",
                local_path.trim()
            )));
        }
        db.relocate_source(&source_id, local_path.trim())?;
        let file_count = db.count_files_by_source(&source_id)? as u64;
        Ok(SourceRelocateResult {
            source_id: source.id.as_str().to_string(),
            local_path: local_path.trim().to_string(),
            file_count,
        })
    });
    api_from_hp(outcome)
}

/// source.rename：重命名媒体源别名。
#[tauri::command]
pub(crate) fn source_rename(
    repo_id: String,
    source_id: String,
    alias: String,
    state: State<AppState>,
) -> ApiResponse<()> {
    let outcome = with_repo_mut(&state, &repo_id, |db| db.rename_source(&source_id, &alias));
    api_from_hp(outcome)
}

/// source.list：列出仓库下**已添加（在线）**的媒体源。
#[tauri::command]
pub(crate) fn source_list(repo_id: String, state: State<AppState>) -> ApiResponse<Vec<SourceItem>> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let sources = db.list_mounted_sources(&repo_id)?;
        Ok(sources.into_iter().map(source_to_item).collect())
    });
    api_from_hp(outcome)
}

/// source.tree：列出仓库下媒体源目录树（实际子文件夹 + 递归文件数）。
///
/// 只含**在线**源：卸载（`mounted = 0`）后必须立即从「已添加的媒体源」消失，
/// 文件索引仍在库中，重新挂载同一路径即恢复（RFC 0003）。
///
/// 被排除的子目录（`source_exclusion`，D149）也**不出现**：排除是视图级软隐藏，
/// 数据一行不删，「取消排除」后原样回来。
#[tauri::command]
pub(crate) fn source_tree(
    repo_id: String,
    state: State<AppState>,
) -> ApiResponse<Vec<SourceTreeNode>> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let sources = db.list_mounted_sources(&repo_id)?;
        let mut out = Vec::with_capacity(sources.len());
        for source in sources {
            // 排除在**建树之前**生效：先把被排除子树下的路径滤掉，再建树。
            // 这样"被排除目录不出现"与"其文件不计入任何父目录的 file_count"由同一份
            // 输入决定；若建完树再回头删节点/改计数，每层都要重算，迟早漏一层。
            let prefixes = db.source_exclusion_prefixes(source.id.as_str())?;
            let paths = db.list_relative_paths_by_source(source.id.as_str())?;
            let paths = retain_visible_paths(paths, &prefixes);
            // **已登记程序根**（D264）：源面板的右键菜单据此分档
            // （程序目录给「扫描媒体 / 扫描文档 / 扫描全量 / 取消登记」，
            // 普通目录给「登记为程序」）。
            let program_roots = db.program_root_entries(source.id.as_str())?;
            // 程序根的相对路径要**先取出来**再建树：程序在 `files` 里是**一行**，
            // 而那一行的 `relative_path` 指向**目录**（`demo\犬公主_alpha2.0_original`）。
            // 建树函数默认"末段是文件名"，不告诉它就会把程序根当成 `demo` 下的一个
            // **文件** ⇒ 树里没有这个程序目录的节点 ⇒ 右键菜单那一档永远不出现
            // （2026-12-10 真机实测抓到的缺陷，见 `hp-repo` 的 `source_tree` 模块文档）。
            let program_paths: Vec<String> = program_roots.iter().map(|(p, _)| p.clone()).collect();
            let tree = build_source_tree(&paths, &program_paths);
            let source_id = source.id.as_str().to_string();
            let name = source
                .alias
                .clone()
                .filter(|a| !a.trim().is_empty())
                .unwrap_or_else(|| last_path_segment(&source.local_path));
            out.push(SourceTreeNode {
                key: format!("src:{source_id}"),
                name,
                relative_path: None,
                local_path: Some(source.local_path.clone()),
                source_id: Some(source_id.clone()),
                file_count: tree.file_count,
                // 源根本身**不是**程序（程序的根一定在源内一层）。
                is_program: false,
                program_file_id: None,
                children: tree_nodes_to_items(tree.children, &source_id, &program_roots),
            });
        }
        Ok(out)
    });
    api_from_hp(outcome)
}

/// 一条媒体源子目录排除记录（D149）。
#[derive(Serialize)]
pub(crate) struct SourceExclusionItem {
    source_id: String,
    relative_path: String,
    excluded_at: String,
}

/// `source.exclusions` / `source.exclude` 的返回体：该范围内的最新排除清单。
#[derive(Serialize)]
pub(crate) struct SourceExclusionList {
    items: Vec<SourceExclusionItem>,
}

/// `source.unexclude` 的返回体：实际取消的条数 + 该源剩余清单。
#[derive(Serialize)]
pub(crate) struct SourceUnexcludeResult {
    removed: u64,
    items: Vec<SourceExclusionItem>,
}

/// source.exclusions：列出被排除的子目录（不给 `source_id` = 整个仓库）。
///
/// 面板右键要用它决定「取消排除」显不显示（有排除才显示），因此支持只取一个源的清单，
/// 也支持一次取全仓库（避免逐源发 N 条命令）。
#[tauri::command]
pub(crate) fn source_exclusions(
    repo_id: String,
    source_id: Option<String>,
    state: State<AppState>,
) -> ApiResponse<SourceExclusionList> {
    let outcome = with_repo(&state, &repo_id, |db| {
        let rows = match source_id.as_deref() {
            Some(id) => db.list_source_exclusions(id)?,
            None => db.list_repo_exclusions(&repo_id)?,
        };
        Ok(SourceExclusionList {
            items: rows.into_iter().map(exclusion_to_item).collect(),
        })
    });
    api_from_hp(outcome)
}

/// source.exclude：把某媒体源下的一个子目录（含其全部后代）排除出仓库视野。
///
/// **软排除**（D149）：一行数据都不删——文件索引、标签、评分、色彩参考、相册成员
/// 全部原样保留，只是不再出现在目录树与媒体库视图里；「取消排除」后即刻完整还原。
/// 与 `source.unmount` 的区别正在这里：卸载是整个源离线且要重新挂载，
/// 排除是源内某个目录、随时可逆。
#[tauri::command]
pub(crate) fn source_exclude(
    repo_id: String,
    source_id: String,
    relative_path: String,
    state: State<AppState>,
) -> ApiResponse<SourceExclusionList> {
    // `repo_id` 不参与查询：`open_repo` 已经绑定当前仓库库，
    // 别的仓库的 source_id 在这里根本查不到（与 `source.scan` 等同口径）。
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        db.exclude_source_dir(&source_id, &relative_path)?;
        // **衍生产物当场收干净**（2026-11-12 用户口径）：被排除的子树只保留索引，已经扫过的
        // 缩略图 / 预览 / 媒体信息 / 波形这些大文件立刻删掉，不等下一次扫描。
        // 缓存按内容哈希寻址且可再生：同一份内容若在可见范围还有副本，清理会**保留**它
        // （先问 `has_visible_content_hash`），因此这里删的只是"本仓库没人再用"的那份。
        // 失败不阻断命令：描述符已经写进 `source_exclusion`，排除本身已经成立；
        // `scan_source_inner` 开头会再收敛一次（历史库也是这样补上的）。
        let _ = purge_excluded_derivatives(db, &source_id, Some(state.thumb_cache.as_ref()));
        Ok(SourceExclusionList {
            items: db
                .list_source_exclusions(&source_id)?
                .into_iter()
                .map(exclusion_to_item)
                .collect(),
        })
    });
    api_from_hp(outcome)
}

/// source.unexclude：取消排除指定的若干子目录（逐个勾选恢复）。
///
/// 只删**被勾选的那几行**，不做任何前缀展开：被排除目录的后代本来就没有单独的行，
/// 它们本来就是"跟着目录一起藏、也跟着目录一起回来"。
#[tauri::command]
pub(crate) fn source_unexclude(
    repo_id: String,
    source_id: String,
    relative_paths: Vec<String>,
    state: State<AppState>,
) -> ApiResponse<SourceUnexcludeResult> {
    let outcome = with_repo_mut(&state, &repo_id, |db| {
        let removed = db.unexclude_source_dirs(&source_id, &relative_paths)?;
        Ok(SourceUnexcludeResult {
            removed,
            items: db
                .list_source_exclusions(&source_id)?
                .into_iter()
                .map(exclusion_to_item)
                .collect(),
        })
    });
    api_from_hp(outcome)
}

fn exclusion_to_item(row: hp_repo::SourceExclusion) -> SourceExclusionItem {
    SourceExclusionItem {
        source_id: row.source_id,
        relative_path: row.relative_path,
        excluded_at: row.excluded_at,
    }
}

/// 将 hp-store 目录树节点转换为可序列化的 `SourceTreeNode`。
///
/// `program_roots` 是该源下**已登记程序根**的 `(相对路径, 程序行 id)`（D264）：
/// 命中它的目录打上 `is_program = true`（并带上 id，供「取消登记」用），
/// 前端据此给**不同的右键菜单**。
///
/// **前缀语义**（`hp_repo::is_under_any_prefix`）：程序根 `a/b` 命中 `a/b` 自身
/// 与 `a/b/...` 全部后代——与扫描器的剪枝判据逐字一致（同一份程序根清单）。
///
/// **id 落在"程序根本身"这一支的每个节点上**：后代目录虽然**不是**程序行
/// （`program.unregister` 只接受程序行的 id），但它们**属于**这个程序——
/// 菜单上的「取消登记」要能取消**拥有**这个目录的那个程序，因此后代节点
/// 也带上**同一个**程序行 id（前端据此不必再查库）。
fn tree_nodes_to_items(
    nodes: Vec<hp_repo::TreeNode>,
    source_id: &str,
    program_roots: &[(String, String)],
) -> Vec<SourceTreeNode> {
    let program_paths: Vec<String> = program_roots.iter().map(|(p, _)| p.clone()).collect();
    nodes
        .into_iter()
        .map(|node| {
            let relative_path = node.relative_path;
            // **最具体**的那个程序根（`a/b/c` 比 `a/b` 更具体）——与扫描器
            // "取最长的命中前缀"同款口径（规划 §13 的程序根边界判定）。
            //
            // 判据用 `is_under_prefix`（**单前缀**版）而不是
            // `is_under_any_prefix`（多前缀版）：后者只接受 `&[String]`，
            // 单个前缀要先造一个 `Vec`（一次 clone）才喂得进去——
            // 那是**为了凑 API 而 clone**，clippy 会报 `cloned_ref_to_slice_refs`。
            // 两条判据逐字一致（`hp-pathrule` 的单测钉住）。
            let program_file_id = program_roots
                .iter()
                .filter(|(p, _)| hp_repo::is_under_prefix(&relative_path, p))
                .max_by_key(|(p, _)| p.len())
                .map(|(_, id)| id.clone());
            SourceTreeNode {
                key: format!("dir:{source_id}/{relative_path}"),
                name: node.name,
                relative_path: Some(relative_path.clone()),
                local_path: None,
                source_id: None,
                file_count: node.file_count,
                is_program: hp_repo::is_under_any_prefix(&relative_path, &program_paths),
                program_file_id,
                children: tree_nodes_to_items(node.children, source_id, program_roots),
            }
        })
        .collect()
}

/// 取路径末级段（兼容 `\` 与 `/`，忽略尾部分隔符）。
fn last_path_segment(path: &str) -> String {
    let trimmed = path.trim_end_matches(['\\', '/']);
    trimmed
        .rsplit(['\\', '/'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or(path)
        .to_string()
}

/// source.scan：扫描/索引媒体源，后台执行并通过事件报告进度。
///
/// 关键约束：
/// - 扫描线程使用**独立仓库库连接**（`RepoDb::open`），不持有仓库句柄锁（D192 起是 `AppState::repo`）。
///   旧实现整段扫描都握着主连接锁，大视频源扫起来后 UI 的每个读写命令都被堵住，
///   表现就是"界面无响应"。
/// - 同一时刻只允许一个扫描任务（重复点击会返回明确错误，而不是堆叠并行写）。
/// - 无论成功、失败还是线程 panic，**必定**发出一个终止事件（completed / error），
///   否则前端浮窗会永远停在原地。
#[tauri::command]
pub(crate) async fn source_scan(
    repo_id: String,
    source_id: String,
    full: Option<bool>,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> ApiAsync<String> {
    let outcome = ensure_repo_binding(&state, &repo_id)
        .and_then(|()| start_source_scan(&state, &app, &source_id, full.unwrap_or(false)));
    api_async(api_from_hp(outcome))
}

/// 扫描的**非命令入口**：实时监听在收到 `file.created` 后用它触发一次增量扫描
/// （2026-11-11 第 37 轮裁决 4）。
///
/// 与命令层共用同一套闸门：`state.tasks.start` 拿不到控制块就返回 `AlreadyExists`
/// ——用户正在扫同一个仓库时，监听**不插队、不排队**，等下一个窗口再说（由监听侧限流）。
pub(crate) fn start_source_scan(
    state: &AppState,
    app: &tauri::AppHandle,
    source_id: &str,
    full: bool,
) -> HpResult<String> {
    // 线程闭包要 `'static`：监听侧传进来的是 `&str`，这里先持有所有权。
    let source_id = source_id.to_string();
    if source_id.trim().is_empty() {
        return Err(HpError::InvalidArgument("媒体源 ID 不能为空".into()));
    }
    let body_state = state.clone();
    let body_app = app.clone();
    let body_source_id = source_id.clone();
    let event_source_id = source_id;
    // 单任务闸门 + 按 `task_id` 登记控制块（登记在启动线程之前，缺陷 0003）
    crate::commands::task_shell::spawn_repo_task(
        state,
        app,
        TaskKind::Scan,
        crate::commands::task_shell::BUSY_CANCELLABLE,
        move |control, repo_path| {
            run_scan(
                &body_state,
                &body_app,
                &control,
                &body_source_id,
                full,
                &repo_path,
            )
        },
        move |app_handle, task_id, result| match result {
            Ok(Ok(outcome)) => app_handle.emit_hp(
                "scan.completed",
                ScanCompletedEvent {
                    task_id: task_id.to_string(),
                    source_id: event_source_id.clone(),
                    indexed: outcome.indexed,
                    changed: outcome.changed,
                    missing: outcome.missing,
                    removed: outcome.removed,
                    skipped: outcome.skipped,
                    cancelled: outcome.cancelled,
                    root_missing: outcome.root_missing,
                },
            ),
            Ok(Err(e)) => app_handle.emit_hp(
                "scan.error",
                ScanErrorEvent {
                    task_id: task_id.to_string(),
                    source_id: event_source_id.clone(),
                    error: e.to_string(),
                },
            ),
            Err(_) => app_handle.emit_hp(
                "scan.error",
                ScanErrorEvent {
                    task_id: task_id.to_string(),
                    source_id: event_source_id.clone(),
                    error: "扫描线程异常终止".into(),
                },
            ),
        },
    )
}

/// 在后台线程执行扫描（独立连接，不占用主连接锁）。
///
/// `control` 是**本任务自己的**控制块：任务 ID 与取消标志都取自它。取消标志会传给
/// `Scanner::scan_source_with_cancel`，因此"登记后、扫描 `reset()` 之前"发出的取消也不会丢。
fn run_scan(
    state: &AppState,
    app: &tauri::AppHandle,
    control: &TaskControl,
    source_id: &str,
    full: bool,
    repo_path: &Path,
) -> HpResult<ScanOutcome> {
    let mut db = RepoDb::open(repo_path)?;

    let source = db
        .get_source(source_id)?
        .ok_or_else(|| HpError::NotFound(format!("媒体源不存在: {source_id}")))?;

    let worker = state.doc_worker.clone();
    let archive_manga_probe = Some(std::sync::Arc::new(move |p: &Path| {
        worker
            .call(
                "manga.probe_archive",
                serde_json::json!({ "path": p.to_string_lossy().to_string() }),
            )
            .ok()
            .map(|res| {
                res.get("has_images").and_then(|v| v.as_bool()) == Some(true)
                    && res.get("encrypted").and_then(|v| v.as_bool()) != Some(true)
            })
            .unwrap_or(false)
    }) as hp_scanner::ArchiveMangaProbe);

    let options = ScanOptions {
        full,
        ffmpeg_bin: state.ffmpeg.ffmpeg_bin(),
        ffprobe_bin: state.ffmpeg.ffprobe_bin(),
        thumbnail_cache: Some((*state.thumb_cache).clone()),
        video_timeout: SCAN_MEDIA_TIMEOUT,
        archive_manga_probe,
    };

    let emit_app = app.clone();
    let emit_task_id = control.task_id().to_string();
    let emit_source_id = source_id.to_string();
    let mut last_emit = Instant::now() - PROGRESS_MIN_INTERVAL;
    let mut last_phase: Option<ScanPhase> = None;
    let mut progress = move |p: &ScanProgress| {
        let phase = match p.phase {
            ScanPhase::Walking => "walking",
            ScanPhase::Indexing => "indexing",
        };
        // 三类帧**一律放行**，其余按 `PROGRESS_MIN_INTERVAL` 节流：
        // - 遍历帧（`total == 0`）：量小（扫描器自带固定间隔节流），
        //   且"已发现 N 个文件"必须实时；
        // - **阶段切换帧**：被 80 ms 节流吞掉会让浮窗在漫长的准备/索引阶段一直停在
        //   上一阶段的文案上（缺陷 0021 的另一半）；
        // - 收尾帧（索引到 100%）：否则进度条到不了终点。
        let walking = p.total == 0;
        let terminal = p.total > 0 && p.processed >= p.total;
        let phase_changed = last_phase != Some(p.phase);
        if !walking && !terminal && !phase_changed && last_emit.elapsed() < PROGRESS_MIN_INTERVAL {
            return;
        }
        last_phase = Some(p.phase);
        last_emit = Instant::now();
        emit_app.emit_hp(
            "scan.progress",
            ScanProgressEvent {
                task_id: emit_task_id.clone(),
                source_id: emit_source_id.clone(),
                processed: p.processed,
                total: p.total,
                phase: phase.to_string(),
                current: p.current.clone(),
                // 整源扫描是**唯一**支持暂停/恢复的长任务（下一个文件处理前生效）。
                pausable: true,
            },
        );
    };

    let cancel = control.cancel_flag();
    let outcome = state.scanner.scan_source_with_cancel(
        &cancel,
        &mut db,
        &source,
        &options,
        &mut progress,
    )?;
    // 成功收尾才给"定期全量校验兜底"盖章：这一轮已经把磁盘与索引逐文件核过一遍，
    // 兜底不必再挑它。**取消的扫描不算**——它没走完，磁盘与索引未必对齐；
    // 失败也走不到这里（上面的 `?` 已经提前返回）。
    if !outcome.cancelled
        && let Err(e) = db.set_verify_checkpoint(source_id, crate::verify_schedule::now_millis())
    {
        // 盖章失败不影响扫描结果，最坏结果只是这个源下一轮又被兜底挑中。
        crate::commands::shared::diag_log(&format!("[verify] 校验时间戳写入失败 {source_id}: {e}"));
    }
    Ok(outcome)
}

/// 取消请求的受理结果。`cancelled: false` = 目标不是当前任务（已结束或从未存在），
/// **不是错误**——前端浮窗的取消按钮处在竞态窗口里，任务恰好收尾不应弹错误。
#[derive(Serialize)]
pub(crate) struct TaskCancelResult {
    cancelled: bool,
}

/// 暂停/恢复请求的受理结果。
///
/// 两个字段缺一不可：`accepted` 说明请求是否**命中当前可暂停任务**，
/// `paused` 说明调用之后该任务的挂起状态——`resume` 受理后 `paused` 必为 `false`，
/// 单看 `paused` 无法把"已恢复"与"任务已结束"区分开。
#[derive(Serialize)]
pub(crate) struct TaskPauseResult {
    accepted: bool,
    paused: bool,
}

/// task.cancel：取消**指定**长任务（`{ taskId }`；缺陷 0003）。
///
/// - 命中当前任务 → 置位该任务自己的取消标志；若它是扫描任务，同时置位 `Scanner`
///   （让"已暂停中的扫描"立刻退出等待）。
/// - 目标不是当前任务 → `cancelled: false`，**一点状态都不动**（幂等，不报错）。
#[tauri::command]
pub(crate) fn task_cancel(
    task_id: String,
    state: State<AppState>,
) -> ApiResponse<TaskCancelResult> {
    let outcome = (|| -> HpResult<TaskCancelResult> {
        if task_id.trim().is_empty() {
            return Err(HpError::InvalidArgument("任务 ID 不能为空".into()));
        }
        let outcome = state.tasks.request_cancel(&task_id);
        if let RequestOutcome::Accepted { kind } = outcome
            && kind == TaskKind::Scan
        {
            state.scanner.cancel();
        }
        Ok(TaskCancelResult {
            cancelled: outcome.is_accepted(),
        })
    })();
    api_from_hp(outcome)
}

/// task.pause：暂停**指定**扫描任务（下一个文件处理前生效）。
///
/// 只有扫描支持暂停（卸载的清理循环没有暂停点）；其余情况一律 `accepted: false`。
#[tauri::command]
pub(crate) fn task_pause(task_id: String, state: State<AppState>) -> ApiResponse<TaskPauseResult> {
    let outcome = (|| -> HpResult<TaskPauseResult> {
        if task_id.trim().is_empty() {
            return Err(HpError::InvalidArgument("任务 ID 不能为空".into()));
        }
        let outcome = state.tasks.request_pause(&task_id);
        if outcome.is_accepted() {
            state.scanner.pause();
        }
        Ok(TaskPauseResult {
            accepted: outcome.is_accepted(),
            paused: outcome.is_accepted(),
        })
    })();
    api_from_hp(outcome)
}

/// task.resume：恢复**指定**已暂停的扫描任务。
#[tauri::command]
pub(crate) fn task_resume(task_id: String, state: State<AppState>) -> ApiResponse<TaskPauseResult> {
    let outcome = (|| -> HpResult<TaskPauseResult> {
        if task_id.trim().is_empty() {
            return Err(HpError::InvalidArgument("任务 ID 不能为空".into()));
        }
        let outcome = state.tasks.request_resume(&task_id);
        if outcome.is_accepted() {
            state.scanner.resume();
        }
        Ok(TaskPauseResult {
            accepted: outcome.is_accepted(),
            // 恢复受理后必然不再挂起；未受理时也没有挂起任何东西。
            paused: false,
        })
    })();
    api_from_hp(outcome)
}

// 事件载荷的权威定义在 `hp-dto`（同一份 Rust 定义生成前端 TS，
// 见 `docs/spec/shared-types.md` 与 `docs/issues/README.md` 第 37 轮）。
// 这里保留旧名字作为别名：命令层与 `file.rs` 的构造点不必跟着改名。
pub(crate) use hp_dto::ScanCompletedPayload as ScanCompletedEvent;
pub(crate) use hp_dto::ScanErrorPayload as ScanErrorEvent;
pub(crate) use hp_dto::ScanProgressPayload as ScanProgressEvent;
pub(crate) use hp_dto::SourceHealthItem;
pub(crate) use hp_dto::SourceHealthResult;
pub(crate) use hp_dto::SourceRelocateResult;
use hp_dto::SourceUnmountCompletedPayload as UnmountCompletedEvent;
use hp_dto::SourceUnmountErrorPayload as UnmountErrorEvent;
use hp_dto::SourceUnmountProgressPayload as UnmountProgressEvent;

#[cfg(test)]
mod tests {
    use super::*;

    /// D264：目录树的「这是程序目录」标记必须**只**打在已登记的程序根那一支。
    ///
    /// 判据是**前缀比对**（`a/b` 命中 `a/b` 自身与 `a/b/...`），与扫描器的剪枝判据
    /// 逐字一致——两处若漂移，界面会给一个"其实没登记"的目录显示程序菜单。
    #[test]
    fn program_flag_marks_only_the_registered_subtree() {
        let program_roots = vec![
            ("SLG/多娜多娜".to_string(), "f-program".to_string()),
            ("RPG/别的游戏".to_string(), "f-other".to_string()),
        ];
        let nodes = vec![hp_repo::TreeNode {
            name: "SLG".into(),
            relative_path: "SLG".into(),
            file_count: 3,
            children: vec![
                hp_repo::TreeNode {
                    name: "多娜多娜".into(),
                    relative_path: "SLG/多娜多娜".into(),
                    file_count: 2,
                    children: vec![hp_repo::TreeNode {
                        name: "ver1.1".into(),
                        relative_path: "SLG/多娜多娜/ver1.1".into(),
                        file_count: 1,
                        children: vec![],
                    }],
                },
                // 同前缀但**不同**层级：`a/bc` 不是 `a/b` 的后代。
                hp_repo::TreeNode {
                    name: "多娜多娜ver1.1".into(),
                    relative_path: "SLG/多娜多娜ver1.1".into(),
                    file_count: 1,
                    children: vec![],
                },
            ],
        }];
        let items = tree_nodes_to_items(nodes, "s1", &program_roots);

        let slg = &items[0];
        assert!(!slg.is_program, "程序根的**上级**不是程序");
        assert!(slg.program_file_id.is_none());

        let program_root = &slg.children[0];
        assert!(program_root.is_program, "程序根本身是程序");
        assert_eq!(
            program_root.program_file_id.as_deref(),
            Some("f-program"),
            "程序根本身要带上程序行 id（「取消登记」命令要它）"
        );

        let inner = &program_root.children[0];
        assert!(inner.is_program, "程序根的后代也在这一支里");
        assert_eq!(
            inner.program_file_id.as_deref(),
            Some("f-program"),
            "后代带上**拥有**它的那个程序行 id（「取消登记」要取消的是那个程序）"
        );

        let sibling = &slg.children[1];
        assert!(
            !sibling.is_program,
            "同前缀不同层级（`SLG/多娜多娜ver1.1`）不是程序根的后代"
        );
        assert!(sibling.program_file_id.is_none());
    }

    /// D264：**嵌套登记**时取**最具体**的那个程序根。
    ///
    /// 外层 `a` 与内层 `a/b` 同时登记时，`a/b` 那一支属于**内层**程序——
    /// 「取消登记」要取消的是**内层**那个（外层还留着）。
    #[test]
    fn nested_program_roots_pick_the_most_specific_one() {
        let program_roots = vec![
            ("Games".to_string(), "f-outer".to_string()),
            ("Games/Alice".to_string(), "f-inner".to_string()),
        ];
        let nodes = vec![hp_repo::TreeNode {
            name: "Games".into(),
            relative_path: "Games".into(),
            file_count: 2,
            children: vec![hp_repo::TreeNode {
                name: "Alice".into(),
                relative_path: "Games/Alice".into(),
                file_count: 1,
                children: vec![],
            }],
        }];
        let items = tree_nodes_to_items(nodes, "s1", &program_roots);
        assert_eq!(items[0].program_file_id.as_deref(), Some("f-outer"));
        assert_eq!(
            items[0].children[0].program_file_id.as_deref(),
            Some("f-inner"),
            "内层程序那一支属于**内层**程序"
        );
    }

    /// D264：**没有登记任何程序**时，整棵树都不带程序标记。
    ///
    /// 这条守住"菜单分档不会被空清单误触发"——普通目录仍是普通目录。
    #[test]
    fn no_program_roots_means_no_program_flag() {
        let nodes = vec![hp_repo::TreeNode {
            name: "SLG".into(),
            relative_path: "SLG".into(),
            file_count: 1,
            children: vec![],
        }];
        let items = tree_nodes_to_items(nodes, "s1", &[]);
        assert!(!items[0].is_program);
        assert!(items[0].program_file_id.is_none());
    }
}
