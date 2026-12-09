//! **按需扫描程序目录内部**的桥接层接线（D263 / 用户口径：「扫描媒体」/「扫描文档」/「扫描全量」）。
//!
//! ## 这一层现在做到哪一步
//!
//! **本阶段（Stage 2）只提供"能力 + 桥接层管线"，不提供 Tauri 命令**。
//! 前端接线是 **Stage 4** 的事（源面板右键菜单）。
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
//! ## 为什么这一层现在**没有** `#[tauri::command]`
//!
//! **本阶段（Stage 2）只交付"能力 + 桥接层管线"**，前端接线是 Stage 4 的事
//! （源面板右键的三个菜单项）。
//!
//! 因此本模块的公开项暂时**没有调用方**——`dead_code` 警告是**预期**的，
//! 但门禁要求 clippy **零 warning**，所以这里定向豁免并写明理由。
//! **豁免范围严格限定到本模块**：Stage 4 接上之后应当**删掉这行豁免**
//! （否则真的写错的东西也会被咽下去——那是"永远绿"的门禁失效形态）。

#![allow(dead_code)]

use std::path::Path;
use std::time::{Duration, Instant};

use hp_core::{HpError, HpResult, ProgramScanScope};
use hp_repo::RepoDb;
use hp_scanner::{ScanOptions, ScanOutcome, ScanPhase, ScanProgress};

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

/// 起一条**按需扫描**任务并**等它跑完**（后台线程，进度与取消照发）。
///
/// Stage 4 的 Tauri 命令直接调这个即可（返回 `taskId` 或直接返回统计都行——
/// 本层已经把两样都备好了：`task_id` 供事件关联，统计供命令应答）。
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
        |_app_handle, _task_id, _result| {
            // **终止事件由调用方（Stage 4 的命令）发**：`scan.completed` / `scan.error`
            // 已经由 `source.scan` 占用，本层复用同一族事件名会让前端分不清
            // 这次是整源扫描还是按需扫描。Stage 4 若要独立事件族，
            // 在这里补发即可（`result` 三态与 `source.scan` 同款）。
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
        ffmpeg_bin: state.ffmpeg_bin.as_ref().clone(),
        ffprobe_bin: state.ffprobe_bin.as_ref().clone(),
        thumbnail_cache: Some((*state.thumb_cache).clone()),
        video_timeout: Duration::from_secs(30),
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
            "scan.progress",
            hp_dto::ScanProgressPayload {
                task_id: task_id.clone(),
                source_id: source_id.to_string(),
                processed: p.processed,
                total: p.total,
                phase: phase.to_string(),
                current: p.current.clone(),
                pausable: false,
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
