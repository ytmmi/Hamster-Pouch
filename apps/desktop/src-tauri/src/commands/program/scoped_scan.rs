//! **按需扫描程序目录内部**的桥接层接线（D264 / 用户口径：「扫描媒体」/「扫描文档」/「扫描全量」）。
//!
//! ## 这一层现在做到哪一步
//!
//! **Stage 2（D263）只提供"能力 + 桥接层管线"，不提供 Tauri 命令**；
//! **Stage 4（D264）把命令接上**：源面板的右键菜单按节点分档，
//! 程序目录给「扫描媒体 / 扫描文档 / 扫描全量 / 取消登记」。
//!
//! 之所以**先把桥接层做出来**：这一层要处理的东西（独立连接、任务闸门、
//! 取消标志、进度事件、写库口径）**与"有没有前端按钮"无关**，而且是最容易
//! 出错的一半。Stage 4 接上的时候只需要：
//!
//! 1. 加一条 `#[tauri::command]`（入参 = `repoId` + `sourceId` + `dirRelativePath` + `scope`），
//! 2. 调 [`start_program_scoped_scan`]，
//! 3. 前端加三个菜单项。
//!
//! ## 两条与整源扫描**不同**的语义（必须记住）
//!
//! 1. **不删任何行**：按需扫描只遍历一棵子树，"没遍历到"≠"磁盘上没了"，
//!    因此缺失检测**完全不适用**（照搬会删掉源里其它目录的成千上万行）。
//! 2. **不剪任何东西**：用户点名了这个目录，"它像不像程序"与本次扫描无关。
//!
//! 两条的细节见 `hp-scanner::scan_subtree` 的模块文档。
//!
//! ## 为什么用**独立连接**
//!
//! 与 `source.scan` / `program.candidates` 同款：按需扫描可能很长（一个游戏目录
//! 里有几万张图），握着**主仓库锁**期间界面上每一条别的命令都会排队等它。
//! 后台线程自己开一条连接（`RepoDb::open`），主锁全程不占。
//!
//! ## 终止事件由**本模块**发（D264）
//!
//! Stage 2 的注释写着「终止事件由调用方（Stage 4 的命令）发」——**现在就是那个调用方**。
//! 事件族是 `program.scan.completed` / `program.scan.error`（**不复用** `scan.completed`
//! / `scan.error`：那条族已被整源扫描占用，前端分不清这次是整源扫描还是按需扫描，
//! 而两者的**收尾动作**不同——按需扫描后要刷的是**程序目录内部**那几棵树）。

use std::path::Path;
use std::time::{Duration, Instant};

use hp_core::{HpError, HpResult, ProgramScanScope};
use hp_repo::RepoDb;
use hp_scanner::{ScanOptions, ScanOutcome, ScanPhase, ScanProgress};
use tauri::State;

use crate::AppState;
use crate::commands::shared::EmitHp;
use crate::commands::shared::ensure_repo_binding;
use crate::tasks::{TaskControl, TaskKind};

/// 进度事件的**节流间隔**（与 `program.candidates` / `source.scan` 同款）。
const PROGRESS_MIN_INTERVAL: Duration = Duration::from_millis(80);

/// **内容范围的入参口径**（前端那一格下拉框的值）。
///
/// 这是**命令入参**的取值域，与**持久化**的取值域（`programs.scan_scope` 的字面量）
/// 刻意分开：入参是**用户说的**（"扫描媒体"），持久化是**系统记的**。
/// 两者的映射只有这一处（[`ProgramScanScope::from_str`]）。
///
/// 三个取值对应用户的三个菜单项：
///
/// | 入参 | 含义 |
/// | --- | --- |
/// | `media` | 「扫描媒体」——图像 / 视频 / 音频 |
/// | `document` | 「扫描文档」——文本类 / PDF |
/// | `all` | 「扫描全量」——全部已知媒体类型 |
///
/// **不接受 `none`**：那意味着"不索引内部"，而那**不需要一次扫描**
/// （直接改那一列即可）。传 `none` 会被拒绝，免得前端把它当成一次空跑。
pub(crate) fn parse_scope(raw: &str) -> HpResult<ProgramScanScope> {
    match ProgramScanScope::from_str(raw.trim()) {
        ProgramScanScope::None => Err(HpError::InvalidArgument(
            "扫描范围不能是「不索引」：那不需要一次扫描（直接关闭该程序的内容扫描即可）".into(),
        )),
        scope => Ok(scope),
    }
}

/// `program.scopedScan` 的请求体（前端只传**范围**与**目录**，源与仓库由外层给）。
#[derive(serde::Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProgramScopedScanArgs {
    /// 程序根目录相对源根的路径（`/` 分隔）。
    pub(crate) dir_relative_path: String,
    /// 内容范围：`media` / `document` / `all`（**不接受 `none``**）。
    pub(crate) scope: String,
}

/// `program.scopedScan`：按需扫描**一个程序目录**的内部（媒体 / 文档 / 全量）。
///
/// **异步长任务**：进度走 `program.scan.progress`，收尾走 `program.scan.completed`
/// / `program.scan.error`（**恰好一条**，含 panic 收敛）。命令本身**等后台跑完**
/// 并返回统计（与 `program.candidates` 同一取舍：结果是一次性的小数据，
/// 让前端多走一趟"收到事件 → 再发一条命令取结果"没有收益）。
///
/// **顺带把范围记进 `programs.scan_scope`**：用户点过「扫描媒体」之后，
/// 之后的整源扫描也按这个范围索引这个程序目录的内部——不然"我明明选了扫描媒体，
/// 下次整源扫描却还是空的"会变成一个说不清的怪现象。
#[tauri::command]
pub(crate) async fn program_scoped_scan(
    repo_id: String,
    source_id: String,
    args: ProgramScopedScanArgs,
    state: State<'_, AppState>,
    app: tauri::AppHandle,
) -> crate::commands::shared::ApiAsync<hp_dto::ProgramScopedScanResult> {
    let outcome = run_scoped_scan_command(&state, &app, &repo_id, &source_id, args).await;
    crate::commands::shared::api_async(crate::commands::shared::api_from_hp(outcome))
}

/// 命令的**真实主体**（`async` 函数，因此可以用 `?` 与 `.await`）。
///
/// 拆出来的唯一理由是**类型**：`#[tauri::command]` 的返回类型是
/// `ApiAsync<T> = Result<ApiResponse<T>, Box<ApiResponse<T>>>`，在它里面直接写
/// `?` 会把 `HpError` 往 `Box<ApiResponse<T>>` 上转（转不了）。于是主体放在
/// 一个返回 `HpResult<T>` 的 `async` 函数里，命令层只做"包装"。
async fn run_scoped_scan_command(
    state: &AppState,
    app: &tauri::AppHandle,
    repo_id: &str,
    source_id: &str,
    args: ProgramScopedScanArgs,
) -> HpResult<hp_dto::ProgramScopedScanResult> {
    // 起任务之前把仓库绑定校验掉（旧 repoId 不该等到后台线程里才查空，D200）。
    ensure_repo_binding(state, repo_id)?;
    let scope = parse_scope(&args.scope)?;
    let dir_rel = args
        .dir_relative_path
        .trim()
        .trim_matches('/')
        .replace('\\', "/");
    if dir_rel.is_empty() {
        return Err(HpError::InvalidArgument(
            "按需扫描必须指定一个程序目录（不能是源根）".into(),
        ));
    }
    // **范围先落库**（`programs.scan_scope`）：即使扫描被取消，用户选的范围
    // 也已经记下来了——"下次整源扫描按这个范围来"是用户的意图，与这一轮
    // 扫完多少无关。落库失败不算致命（下面的扫描照跑），因此这里只留诊断日志。
    persist_scan_scope(state, repo_id, source_id, &dir_rel, scope);
    let (task_id, outcome) =
        start_program_scoped_scan(state, app, repo_id, source_id.to_string(), dir_rel, scope)
            .await?;
    Ok(hp_dto::ProgramScopedScanResult {
        task_id,
        indexed: outcome.indexed,
        changed: outcome.changed,
        skipped: outcome.skipped,
        cancelled: outcome.cancelled,
    })
}

/// 把用户选定的范围写进 `programs.scan_scope`（**失败不阻断**扫描）。
///
/// 落点是 `programs` 表（迁移 `repo/0018`）：那一列不进任何 JOIN，加它零风险
/// （规划 §10.1 的 JOIN 偏移契约）。
///
/// **为什么失败不阻断**：这一列是**用户偏好**，不是数据完整性约束；
/// 写不进去（例如程序行被并发删了）不该让一次已经能跑的扫描失败。
fn persist_scan_scope(
    state: &AppState,
    repo_id: &str,
    source_id: &str,
    dir_rel: &str,
    scope: ProgramScanScope,
) {
    let outcome = crate::commands::shared::with_repo_mut(state, repo_id, |db| {
        let Some(file) = db.get_file_by_path(source_id, dir_rel)? else {
            return Ok(());
        };
        if !file.media_type.is_program() {
            return Ok(());
        }
        db.set_program_scan_scope(file.id.as_str(), scope)
    });
    if let Err(e) = outcome {
        crate::commands::shared::diag_log(&format!(
            "[program] 写入内容范围失败 {source_id}/{dir_rel}: {e}"
        ));
    }
}

/// 起一条**按需扫描**任务并**等它跑完**（后台线程，进度与取消照发）。
///
/// `repo_id` 在这里**不是摆设**：它经 [`ensure_repo_binding`] 校验当前打开的仓库
/// 与前端给的是同一个（旧 repoId 必须**立刻**报 not_found，不能等到后台线程里
/// 才查空——那是 D200 的口径）。
pub(crate) async fn start_program_scoped_scan(
    state: &AppState,
    app: &tauri::AppHandle,
    repo_id: &str,
    source_id: String,
    dir_relative_path: String,
    scope: ProgramScanScope,
) -> HpResult<(String, ScanOutcome)> {
    // 起任务之前把仓库绑定校验掉（旧 repoId 不该等到后台线程里才查空，D200）。
    ensure_repo_binding(state, repo_id)?;
    let source_id = source_id.trim().to_string();
    if source_id.is_empty() {
        return Err(HpError::InvalidArgument("媒体源 ID 不能为空".into()));
    }
    let dir_rel = dir_relative_path
        .trim()
        .trim_matches('/')
        .replace('\\', "/");
    if dir_rel.is_empty() {
        return Err(HpError::InvalidArgument(
            "按需扫描必须指定一个程序目录（不能是源根）".into(),
        ));
    }
    let body_app = app.clone();
    let body_source = source_id.clone();
    let body_dir = dir_rel.clone();
    let event_source = source_id.clone();
    let event_dir = dir_rel.clone();
    // 线程闭包要 `'static`：`state` 是借用，先持有它的一份克隆（`AppState` 内部全是
    // `Arc`，克隆很便宜——与 `start_source_scan` 同一手法）。
    let body_state = state.clone();

    let (task_id, handle) = crate::commands::task_shell::spawn_repo_task_join(
        state,
        app,
        TaskKind::ProgramScan,
        crate::commands::task_shell::BUSY_CANCELLABLE,
        move |control, repo_path| {
            run_scoped_scan(
                &body_app,
                &control,
                &body_source,
                &body_dir,
                scope,
                &repo_path,
                &body_state,
            )
        },
        move |app_handle, task_id, result| {
            // **终止事件由本模块发**（Stage 2 留下的就是这一块）：`scan.completed` /
            // `scan.error` 已经由 `source.scan` 占用，本层复用同一族事件名会让前端
            // 分不清这次是整源扫描还是按需扫描。因此另起一族
            // `program.scan.completed` / `program.scan.error`。
            let task_id = task_id.to_string();
            match result {
                Ok(Ok(outcome)) => app_handle.emit_hp(
                    "program.scan.completed",
                    hp_dto::ProgramScanCompletedPayload {
                        task_id,
                        source_id: event_source.clone(),
                        dir_relative_path: event_dir.clone(),
                        scope: scope.as_str().to_string(),
                        indexed: outcome.indexed,
                        changed: outcome.changed,
                        skipped: outcome.skipped,
                        cancelled: outcome.cancelled,
                    },
                ),
                Ok(Err(e)) => app_handle.emit_hp(
                    "program.scan.error",
                    hp_dto::ProgramScanErrorPayload {
                        task_id,
                        source_id: event_source.clone(),
                        dir_relative_path: event_dir.clone(),
                        error: e.to_string(),
                    },
                ),
                Err(_) => app_handle.emit_hp(
                    "program.scan.error",
                    hp_dto::ProgramScanErrorPayload {
                        task_id,
                        source_id: event_source.clone(),
                        dir_relative_path: event_dir.clone(),
                        error: "按需扫描线程异常终止".into(),
                    },
                ),
            }
        },
    )?;
    let result = handle
        .await
        .map_err(|e| HpError::Io(format!("按需扫描任务异常: {e}")))?;
    match result {
        Ok(Ok(outcome)) => Ok((task_id, outcome)),
        Ok(Err(e)) => Err(e),
        Err(_) => Err(HpError::Io("按需扫描线程异常终止".into())),
    }
}

/// 后台线程主体：独立连接 + 按需扫描 + 发进度 + 认取消。
fn run_scoped_scan(
    app: &tauri::AppHandle,
    control: &TaskControl,
    source_id: &str,
    dir_rel: &str,
    scope: ProgramScanScope,
    repo_path: &Path,
    state: &AppState,
) -> HpResult<ScanOutcome> {
    let mut db = RepoDb::open(repo_path)?;
    let source = db
        .get_source(source_id)?
        .ok_or_else(|| HpError::NotFound(format!("媒体源不存在: {source_id}")))?;

    let options = ScanOptions {
        full: false,
        ffmpeg_bin: state.ffmpeg.ffmpeg_bin(),
        ffprobe_bin: state.ffmpeg.ffprobe_bin(),
        thumbnail_cache: Some((*state.thumb_cache).clone()),
        video_timeout: Duration::from_secs(30),
        archive_manga_probe: None,
    };

    let task_id = control.task_id().to_string();
    let mut last_emit = Instant::now() - PROGRESS_MIN_INTERVAL;
    let mut last_phase: Option<ScanPhase> = None;
    let cancel = control.cancel_flag();
    let mut progress = move |p: &ScanProgress| {
        let phase = match p.phase {
            ScanPhase::Walking => "walking",
            ScanPhase::Indexing => "indexing",
        };
        let walking = p.total == 0;
        let terminal = p.total > 0 && p.processed >= p.total;
        let phase_changed = last_phase != Some(p.phase);
        if !walking && !terminal && !phase_changed && last_emit.elapsed() < PROGRESS_MIN_INTERVAL {
            return;
        }
        last_phase = Some(p.phase);
        last_emit = Instant::now();
        app.emit_hp(
            "program.scan.progress",
            hp_dto::ProgramScanProgressPayload {
                task_id: task_id.clone(),
                source_id: source_id.to_string(),
                dir_relative_path: dir_rel.to_string(),
                processed: p.processed,
                total: p.total,
                phase: phase.to_string(),
                current: p.current.clone(),
            },
        );
    };

    state.scanner.scan_program_subtree_with_cancel(
        Some(&cancel),
        &mut db,
        &source,
        dir_rel,
        scope,
        &options,
        &mut progress,
    )
}
